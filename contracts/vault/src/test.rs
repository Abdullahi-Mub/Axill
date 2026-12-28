extern crate std;

use std::string::ToString;

use ml_dsa::{signature::Keypair, MlDsa44, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, Bytes, BytesN, Env, String,
};

use crate::{message, Error, Limits, Payment, Status, Supplier, Vault, VaultClient, APPROVAL_WINDOW};

const USDC: i128 = 10_000_000;

struct World {
    env: Env,
    vault: VaultClient<'static>,
    token: TokenClient<'static>,
    phone: SigningKey<MlDsa44>,
    acme: Address,
}

fn phone(seed: u8) -> SigningKey<MlDsa44> {
    SigningKey::from_seed(&[seed; 32].into())
}

fn sign_with(env: &Env, key: &SigningKey<MlDsa44>, message: &Bytes, context: &[u8]) -> BytesN<2420> {
    let message: std::vec::Vec<u8> = message.iter().collect();
    let signature = key
        .expanded_key()
        .sign_deterministic(&message, context)
        .unwrap();
    BytesN::from_array(env, signature.encode().as_slice().try_into().unwrap())
}

/// The compiled contract the desk uploads to Stellar.
const SHIPPED: &[u8] = include_bytes!("../../wasm/vault.wasm");

/// Runs the source, or with `AXILL_TEST_WASM=1` the compiled file that ships, so
/// the same tests cover both.
fn register(env: &Env, args: (Address, Address, BytesN<1312>, Limits)) -> Address {
    if std::env::var_os("AXILL_TEST_WASM").is_some() {
        env.register(SHIPPED, args)
    } else {
        env.register(Vault, args)
    }
}

impl World {
    /// A vault holding 1,000 USDC, limits 100 a payment and 150 a day, and one
    /// approved supplier, Acme (id 1).
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_800_000_000);

        let issuer = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let token = TokenClient::new(&env, &issuer.address());
        let phone = phone(7);
        let public: BytesN<1312> = BytesN::from_array(
            &env,
            phone.verifying_key().encode().as_slice().try_into().unwrap(),
        );
        let limits = Limits { per_payment: 100 * USDC, per_day: 150 * USDC };
        let id = register(&env, (Address::generate(&env), token.address.clone(), public, limits));
        StellarAssetClient::new(&env, &token.address).mint(&id, &(1_000 * USDC));

        let world = World {
            vault: VaultClient::new(&env, &id),
            token,
            phone,
            acme: Address::generate(&env),
            env,
        };
        world.add("Acme", &world.acme);
        world
    }

    fn text(&self, value: &str) -> String {
        String::from_str(&self.env, value)
    }

    fn sign(&self, message: &Bytes) -> BytesN<2420> {
        sign_with(&self.env, &self.phone, message, message::CONTEXT)
    }

    fn message(&self, build: impl FnOnce(&Env) -> Bytes) -> Bytes {
        self.env.as_contract(&self.vault.address, || build(&self.env))
    }

    fn add(&self, name: &str, pay_to: &Address) -> u32 {
        let supplier = self.supplier(name, pay_to);
        let nonce = self.vault.overview().nonce;
        let message = self.message(|env| message::add_supplier(env, nonce, &supplier));
        self.vault.add_supplier(&supplier.name, pay_to, &self.sign(&message))
    }

    fn supplier(&self, name: &str, pay_to: &Address) -> Supplier {
        Supplier { name: self.text(name), pay_to: pay_to.clone(), active: true }
    }

    fn stage(&self, amount: i128, invoice: &str) -> u64 {
        self.vault.stage(&1, &amount, &self.text(invoice))
    }

    fn approve(&self, id: u64) -> BytesN<2420> {
        self.sign(&self.vault.pay_message(&id))
    }

    fn balance(&self) -> i128 {
        self.token.balance(&self.acme)
    }
}

#[test]
fn pays_the_supplier_once_approved() {
    let w = World::new();
    let id = w.stage(40 * USDC, "INV-1");
    assert_eq!(w.balance(), 0, "lining up a payment moves nothing");

    let approval = w.approve(id);
    w.vault.pay(&id, &approval);
    assert_eq!(w.balance(), 40 * USDC);
    assert_eq!(w.vault.payment(&id).status, Status::Paid);
    assert_eq!(w.vault.overview().spent_today, 40 * USDC);

    assert_eq!(w.vault.try_pay(&id, &approval), Err(Ok(Error::NotStaged)));
    assert_eq!(w.balance(), 40 * USDC);
}

#[test]
fn refuses_a_different_phone() {
    let w = World::new();
    let id = w.stage(USDC, "INV-1");
    let forged = sign_with(&w.env, &phone(8), &w.vault.pay_message(&id), message::CONTEXT);
    assert!(w.vault.try_pay(&id, &forged).is_err());
    assert_eq!(w.balance(), 0);
}

#[test]
fn refuses_a_signature_made_for_another_app() {
    let w = World::new();
    let id = w.stage(USDC, "INV-1");
    let other = sign_with(&w.env, &w.phone, &w.vault.pay_message(&id), b"something-else");
    assert!(w.vault.try_pay(&id, &other).is_err());
}

#[test]
fn refuses_when_the_amount_or_name_shown_was_different() {
    let w = World::new();
    let id = w.stage(90 * USDC, "INV-1");
    let real = w.vault.payment(&id);
    let supplier = w.supplier("Acme", &w.acme);

    let cheaper = Payment { amount: 9 * USDC, ..real.clone() };
    let renamed = w.supplier("Someone you trust", &w.acme);
    for lie in [
        w.message(|env| message::pay(env, id, &cheaper, &supplier)),
        w.message(|env| message::pay(env, id, &real, &renamed)),
        w.message(|env| message::pay(env, id + 1, &real, &supplier)),
    ] {
        assert!(w.vault.try_pay(&id, &w.sign(&lie)).is_err());
    }
    assert_eq!(w.balance(), 0);
}

#[test]
fn an_approval_dies_when_the_supplier_address_changes() {
    let w = World::new();
    let id = w.stage(USDC, "INV-1");
    let approval = w.approve(id);

    let moved = w.supplier("Acme", &Address::generate(&w.env));
    let nonce = w.vault.overview().nonce;
    let message = w.message(|env| message::update_supplier(env, nonce, 1, &moved));
    w.vault.update_supplier(&1, &moved.name, &moved.pay_to, &w.sign(&message));

    assert!(w.vault.try_pay(&id, &approval).is_err());
}

#[test]
fn blocks_the_same_invoice_however_it_is_written() {
    let w = World::new();
    let id = w.stage(USDC, "INV-001");
    for again in ["INV-001", "inv 001", "Inv/001"] {
        assert_eq!(
            w.vault.try_stage(&1, &USDC, &w.text(again)),
            Err(Ok(Error::DuplicateInvoice))
        );
    }
    w.vault.pay(&id, &w.approve(id));
    assert_eq!(
        w.vault.try_stage(&1, &USDC, &w.text("INV-001")),
        Err(Ok(Error::DuplicateInvoice))
    );
    assert_eq!(w.vault.invoice_payment(&1, &w.text("inv001")), Some(id));

    // A different supplier may use the same number.
    let other = w.add("Other", &Address::generate(&w.env));
    w.vault.stage(&other, &USDC, &w.text("INV-001"));
}

#[test]
fn cancelling_frees_the_number_but_kills_the_approval() {
    let w = World::new();
    let first = w.stage(USDC, "INV-1");
    let approval = w.approve(first);
    w.vault.cancel(&first);
    assert_eq!(w.vault.try_pay(&first, &approval), Err(Ok(Error::NotStaged)));

    let second = w.stage(USDC, "INV-1");
    assert!(w.vault.try_pay(&second, &approval).is_err());
    w.vault.pay(&second, &w.approve(second));
    assert_eq!(w.vault.try_cancel(&second), Err(Ok(Error::NotStaged)));
}

#[test]
fn enforces_the_limits() {
    let w = World::new();
    assert_eq!(
        w.vault.try_stage(&1, &(100 * USDC + 1), &w.text("BIG")),
        Err(Ok(Error::OverPaymentLimit))
    );
    for amount in [0, -5] {
        assert_eq!(
            w.vault.try_stage(&1, &amount, &w.text("ZERO")),
            Err(Ok(Error::BadAmount))
        );
    }

    let a = w.stage(100 * USDC, "A");
    let b = w.stage(51 * USDC, "B");
    w.vault.pay(&a, &w.approve(a));
    let approval = w.approve(b);
    assert_eq!(w.vault.try_pay(&b, &approval), Err(Ok(Error::OverDailyLimit)));

    w.env.ledger().with_mut(|l| l.timestamp += 86_400);
    w.vault.pay(&b, &approval);
    assert_eq!(w.balance(), 151 * USDC);
}

#[test]
fn a_lowered_limit_stops_payments_already_lined_up() {
    let w = World::new();
    let id = w.stage(50 * USDC, "A");
    let approval = w.approve(id);

    let limits = Limits { per_payment: 10 * USDC, per_day: 10 * USDC };
    let nonce = w.vault.overview().nonce;
    let message = w.message(|env| message::set_limits(env, nonce, &limits));
    let signature = w.sign(&message);
    w.vault.set_limits(&limits, &signature);
    assert_eq!(w.vault.try_pay(&id, &approval), Err(Ok(Error::OverPaymentLimit)));

    // The same signature cannot be played back later.
    assert!(w.vault.try_set_limits(&limits, &signature).is_err());
}

#[test]
fn approvals_expire() {
    let w = World::new();
    let id = w.stage(USDC, "A");
    let approval = w.approve(id);
    w.env.ledger().with_mut(|l| l.timestamp += APPROVAL_WINDOW + 1);
    assert_eq!(w.vault.try_pay(&id, &approval), Err(Ok(Error::Expired)));
}

#[test]
fn suppliers_need_the_phone() {
    let w = World::new();
    let thief = Address::generate(&w.env);
    let supplier = w.supplier("Acme Billing", &thief);
    let nonce = w.vault.overview().nonce;
    let message = w.message(|env| message::add_supplier(env, nonce, &supplier));
    let forged = sign_with(&w.env, &phone(9), &message, message::CONTEXT);
    assert!(w.vault.try_add_supplier(&supplier.name, &thief, &forged).is_err());
    assert_eq!(
        w.vault.try_stage(&2, &USDC, &w.text("X")),
        Err(Ok(Error::UnknownSupplier))
    );
}

#[test]
fn a_removed_supplier_cannot_be_paid() {
    let w = World::new();
    let id = w.stage(USDC, "A");
    let approval = w.approve(id);
    let supplier = w.supplier("Acme", &w.acme);
    let nonce = w.vault.overview().nonce;
    let message = w.message(|env| message::remove_supplier(env, nonce, 1, &supplier));
    w.vault.remove_supplier(&1, &w.sign(&message));

    assert_eq!(w.vault.try_pay(&id, &approval), Err(Ok(Error::SupplierRemoved)));
    assert_eq!(
        w.vault.try_stage(&1, &USDC, &w.text("B")),
        Err(Ok(Error::SupplierRemoved))
    );
    assert!(!w.vault.suppliers(&1, &10).get(0).unwrap().active);
}

#[test]
fn an_address_cannot_be_listed_twice_to_dodge_the_repeat_check() {
    let w = World::new();
    let id = w.stage(USDC, "A");
    w.vault.pay(&id, &w.approve(id));

    let add_again = || {
        let twin = w.supplier("Acme Two", &w.acme);
        let nonce = w.vault.overview().nonce;
        let message = w.message(|env| message::add_supplier(env, nonce, &twin));
        w.vault.try_add_supplier(&twin.name, &w.acme, &w.sign(&message))
    };
    assert_eq!(add_again(), Err(Ok(Error::AddressTaken)));

    let acme = w.supplier("Acme", &w.acme);
    let nonce = w.vault.overview().nonce;
    let message = w.message(|env| message::remove_supplier(env, nonce, 1, &acme));
    w.vault.remove_supplier(&1, &w.sign(&message));
    assert_eq!(add_again(), Err(Ok(Error::AddressTaken)));

    // Bringing the supplier back keeps their history.
    let message = w.message(|env| message::update_supplier(env, nonce + 1, 1, &acme));
    w.vault.update_supplier(&1, &acme.name, &w.acme, &w.sign(&message));
    assert_eq!(
        w.vault.try_stage(&1, &USDC, &w.text("A")),
        Err(Ok(Error::DuplicateInvoice))
    );
}

#[test]
fn only_the_operator_can_line_up_or_cancel() {
    let w = World::new();
    let id = w.stage(USDC, "A");
    w.env.set_auths(&[]);
    assert!(w.vault.try_stage(&1, &USDC, &w.text("B")).is_err());
    assert!(w.vault.try_cancel(&id).is_err());
}

#[test]
fn rejects_unusable_text() {
    let w = World::new();
    for bad in ["", "---", &"9".repeat(65)] {
        assert_eq!(
            w.vault.try_stage(&1, &USDC, &w.text(bad)),
            Err(Ok(Error::BadInvoiceNumber))
        );
    }
}

#[test]
fn a_vault_cannot_be_made_with_senseless_limits() {
    for (per_payment, per_day) in [(0, 10), (-1, 10), (10, 9), (0, 0)] {
        let made = std::panic::catch_unwind(|| {
            let env = Env::default();
            let key = BytesN::from_array(&env, &[0; 1312]);
            let someone = Address::generate(&env);
            register(&env, (someone.clone(), someone, key, Limits { per_payment, per_day }));
        });
        assert!(made.is_err(), "{per_payment} a payment and {per_day} a day was accepted");
    }
}

#[test]
fn anyone_may_deliver_a_genuine_approval() {
    let w = World::new();
    let id = w.stage(USDC, "A");
    let approval = w.approve(id);
    w.env.set_auths(&[]);
    w.vault.pay(&id, &approval);
    assert_eq!(w.balance(), USDC);
}

#[test]
fn an_approval_fits_only_the_vault_it_was_made_for() {
    let w = World::new();
    let overview = w.vault.overview();
    let twin_id = register(
        &w.env,
        (overview.operator, overview.token, overview.approver, overview.limits),
    );
    StellarAssetClient::new(&w.env, &w.token.address).mint(&twin_id, &(1_000 * USDC));
    let twin = VaultClient::new(&w.env, &twin_id);

    // The same phone, supplier, nonce, payment number, amount and invoice on both.
    let acme = w.supplier("Acme", &w.acme);
    let for_first = w.message(|env| message::add_supplier(env, 0, &acme));
    assert!(twin.try_add_supplier(&acme.name, &w.acme, &w.sign(&for_first)).is_err());
    let for_twin = w.env.as_contract(&twin_id, || message::add_supplier(&w.env, 0, &acme));
    twin.add_supplier(&acme.name, &w.acme, &w.sign(&for_twin));

    let id = w.stage(USDC, "A");
    assert_eq!(twin.stage(&1, &USDC, &w.text("A")), id);
    assert!(twin.try_pay(&id, &w.approve(id)).is_err());
    assert_eq!(w.balance(), 0);
}

#[test]
fn an_approval_made_on_another_network_is_refused() {
    let w = World::new();
    let id = w.stage(USDC, "A");
    let approval = w.approve(id);
    w.env.ledger().set_network_id([9; 32]);
    assert!(w.vault.try_pay(&id, &approval).is_err());
    assert_eq!(w.balance(), 0);
}

#[test]
fn a_refused_change_does_not_use_up_the_nonce() {
    let w = World::new();
    let nonce = w.vault.overview().nonce;
    let limits = Limits { per_payment: 20 * USDC, per_day: 30 * USDC };
    let message = w.message(|env| message::set_limits(env, nonce, &limits));
    let forged = sign_with(&w.env, &phone(9), &message, message::CONTEXT);
    assert!(w.vault.try_set_limits(&limits, &forged).is_err());
    assert_eq!(w.vault.overview().nonce, nonce);

    w.vault.set_limits(&limits, &w.sign(&message));
    assert_eq!(w.vault.overview().limits, limits);
    assert_eq!(w.vault.overview().nonce, nonce + 1);
}

#[test]
fn a_supplier_cannot_move_to_an_address_that_belongs_to_another() {
    let w = World::new();
    let other = Address::generate(&w.env);
    let id = w.add("Other", &other);
    let nonce = w.vault.overview().nonce;
    let update = |name: &str, pay_to: &Address, nonce: u64| {
        let changed = w.supplier(name, pay_to);
        let message = w.message(|env| message::update_supplier(env, nonce, id, &changed));
        w.vault.try_update_supplier(&id, &changed.name, pay_to, &w.sign(&message))
    };
    assert_eq!(update("Other", &w.acme, nonce), Err(Ok(Error::AddressTaken)));
    assert_eq!(w.vault.suppliers(&id, &1).get(0).unwrap().pay_to, other);

    // An address they have left still counts as theirs, so they may go back to it.
    let new = Address::generate(&w.env);
    assert!(update("Other", &new, nonce).is_ok());
    assert!(update("Other", &other, nonce + 1).is_ok());
}

#[test]
fn an_expired_payment_holds_its_number_until_it_is_cancelled() {
    let w = World::new();
    let id = w.stage(USDC, "A");
    let approval = w.approve(id);
    w.env.ledger().with_mut(|l| l.timestamp += APPROVAL_WINDOW + 1);
    assert_eq!(w.vault.try_pay(&id, &approval), Err(Ok(Error::Expired)));
    assert_eq!(
        w.vault.try_stage(&1, &USDC, &w.text("A")),
        Err(Ok(Error::DuplicateInvoice))
    );
    w.vault.cancel(&id);
    let again = w.stage(USDC, "A");
    w.vault.pay(&again, &w.approve(again));
    assert_eq!(w.balance(), USDC);
}

#[test]
fn an_approval_still_works_at_the_last_second() {
    let w = World::new();
    let id = w.stage(USDC, "A");
    let approval = w.approve(id);
    w.env.ledger().with_mut(|l| l.timestamp += APPROVAL_WINDOW);
    w.vault.pay(&id, &approval);
    assert_eq!(w.balance(), USDC);
}

#[test]
fn a_payment_the_vault_cannot_afford_can_be_tried_again() {
    let w = World::new();
    let limits = Limits { per_payment: 2_000 * USDC, per_day: 5_000 * USDC };
    let nonce = w.vault.overview().nonce;
    let message = w.message(|env| message::set_limits(env, nonce, &limits));
    w.vault.set_limits(&limits, &w.sign(&message));

    let id = w.stage(1_500 * USDC, "A");
    let approval = w.approve(id);
    assert!(w.vault.try_pay(&id, &approval).is_err());
    assert_eq!(w.vault.payment(&id).status, Status::Staged);
    assert_eq!(w.vault.overview().spent_today, 0);

    StellarAssetClient::new(&w.env, &w.token.address).mint(&w.vault.address, &(500 * USDC));
    w.vault.pay(&id, &approval);
    assert_eq!(w.balance(), 1_500 * USDC);
}

#[test]
fn rejects_unusable_names() {
    let w = World::new();
    let nonce = w.vault.overview().nonce;
    for bad in ["", &"x".repeat(65)] {
        let supplier = w.supplier(bad, &Address::generate(&w.env));
        let message = w.message(|env| message::add_supplier(env, nonce, &supplier));
        assert_eq!(
            w.vault.try_add_supplier(&supplier.name, &supplier.pay_to, &w.sign(&message)),
            Err(Ok(Error::BadName))
        );
    }
    assert_eq!(w.vault.overview().supplier_count, 1);
}

#[test]
fn lists_suppliers_a_page_at_a_time() {
    let w = World::new();
    for name in ["Two", "Three"] {
        w.add(name, &Address::generate(&w.env));
    }
    let names = |start, count| -> std::vec::Vec<std::string::String> {
        w.vault.suppliers(&start, &count).iter().map(|s| s.name.to_string()).collect()
    };
    assert_eq!(names(1, 2), ["Acme", "Two"]);
    assert_eq!(names(3, 50), ["Three"]);
    assert!(names(4, 50).is_empty());
    assert_eq!(names(1, u32::MAX).len(), 3);
}

/// Fifteen hundred random calls, checked against a simple model of what should have
/// happened. Whatever the order, money leaves only as the rules allow.
#[test]
fn random_use_never_breaks_the_rules() {
    let runs = [1u64, 2, 3, 4, 5, 6].map(|seed| std::thread::spawn(move || random_run(seed)));
    for run in runs {
        run.join().unwrap();
    }
}

fn random_run(seed: u64) {
    let w = World::new();
    w.env.cost_estimate().budget().reset_unlimited();
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    let mut random = |below: u64| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state % below
    };
    let (mut paid, mut today) = (0i128, 0i128);
    let mut day = w.env.ledger().timestamp() / 86_400;
    let mut paid_invoices = std::collections::HashSet::new();
    let mut invoices: std::vec::Vec<u64> = std::vec![0];

    for _ in 0..250 {
        match random(10) {
            0..=3 => {
                let number = random(40);
                let amount = random(120 * USDC as u64) as i128 - USDC;
                if let Ok(Ok(id)) = w.vault.try_stage(&1, &amount, &w.text(&std::format!("INV-{number}"))) {
                    assert!(amount > 0 && amount <= 100 * USDC);
                    assert!(!paid_invoices.contains(&number), "a paid invoice was lined up again");
                    assert_eq!(id as usize, invoices.len());
                    invoices.push(number);
                }
            }
            4..=7 => {
                let id = random(invoices.len() as u64 + 1);
                let Ok(Ok(message)) = w.vault.try_pay_message(&id) else { continue };
                let genuine = random(4) > 0;
                let key = if genuine { phone(7) } else { phone(8) };
                let signature = sign_with(&w.env, &key, &message, message::CONTEXT);
                let amount = w.vault.payment(&id).amount;
                if w.vault.try_pay(&id, &signature).is_ok() {
                    assert!(genuine, "paid on a forged signature");
                    assert!(paid_invoices.insert(invoices[id as usize]), "an invoice was paid twice");
                    paid += amount;
                    today += amount;
                }
            }
            8 => drop(w.vault.try_cancel(&random(invoices.len() as u64 + 1))),
            _ => w.env.ledger().with_mut(|l| l.timestamp += random(2 * 86_400)),
        }
        let now = w.env.ledger().timestamp() / 86_400;
        if now != day {
            (day, today) = (now, 0);
        }
        assert!(today <= 150 * USDC, "over the daily limit");
        assert_eq!(w.vault.overview().spent_today, today);
        assert_eq!(w.balance(), paid, "the supplier holds exactly what was approved");
        assert_eq!(w.token.balance(&w.vault.address), 1_000 * USDC - paid);
    }
    assert!(paid > 0, "the run never paid anything, so it proved nothing");
}
