extern crate std;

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
        let id = env.register(
            Vault,
            (Address::generate(&env), token.address.clone(), public, limits),
        );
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
