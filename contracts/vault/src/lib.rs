#![no_std]
//! A USDC vault that pays bills.
//!
//! Two parties use it, with very different powers:
//!
//! * The **operator** is the online computer. It can line up a payment to an
//!   approved supplier, or cancel one. It cannot move money.
//! * The **approver** is an ML-DSA-44 key held on an offline phone. Every
//!   payment, supplier change and limit change needs its signature.
//!
//! Anyone may deliver the approver's signature, because the signature only fits
//! one exact action on this vault and works once.

mod message;
mod types;

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contractimpl, contracttype, token::TokenClient, Address, Bytes, Env, String, Vec,
};

pub use types::*;

const DAY: u64 = 24 * 60 * 60;
/// How long a lined-up payment waits for approval.
pub const APPROVAL_WINDOW: u64 = 7 * DAY;
const MAX_NAME: u32 = 64;
const MAX_INVOICE: u32 = 64;

const LEDGERS_PER_DAY: u32 = 17_280;
const TTL_LOW: u32 = 30 * LEDGERS_PER_DAY;
const TTL_HIGH: u32 = 120 * LEDGERS_PER_DAY;

#[contracttype]
enum Key {
    Operator,
    Token,
    Approver,
    Limits,
    Nonce,
    SupplierCount,
    PaymentCount,
    Supplier(u32),
    Payment(u64),
    /// (supplier, normalised invoice number) -> payment id
    Invoice(u32, Bytes),
    /// Address -> the one supplier it has ever belonged to
    Owner(Address),
    /// Total paid on a UTC day
    Spent(u64),
}

#[contract]
pub struct Vault;

#[contractimpl]
impl Vault {
    pub fn __constructor(
        env: Env,
        operator: Address,
        token: Address,
        approver: ApproverKey,
        limits: Limits,
    ) -> Result<(), Error> {
        check_limits(&limits)?;
        let store = env.storage().instance();
        store.set(&Key::Operator, &operator);
        store.set(&Key::Token, &token);
        store.set(&Key::Approver, &approver);
        store.set(&Key::Limits, &limits);
        store.set(&Key::Nonce, &0u64);
        store.set(&Key::SupplierCount, &0u32);
        store.set(&Key::PaymentCount, &0u64);
        Ok(())
    }

    // ---- The operator: line up and cancel -------------------------------

    /// Lines up a payment. No money moves.
    pub fn stage(
        env: Env,
        supplier_id: u32,
        amount: i128,
        invoice: String,
    ) -> Result<u64, Error> {
        operator(&env).require_auth();

        if amount <= 0 {
            return Err(Error::BadAmount);
        }
        active_supplier(&env, supplier_id)?;
        if amount > limits(&env).per_payment {
            return Err(Error::OverPaymentLimit);
        }
        let invoice_key = Key::Invoice(supplier_id, normalise(&env, &invoice)?);
        if env.storage().persistent().has(&invoice_key) {
            return Err(Error::DuplicateInvoice);
        }

        let id: u64 = get::<u64>(&env, &Key::PaymentCount) + 1;
        env.storage().instance().set(&Key::PaymentCount, &id);
        save(&env, &invoice_key, &id);
        save(
            &env,
            &Key::Payment(id),
            &Payment {
                supplier_id,
                amount,
                invoice,
                expires_at: env.ledger().timestamp() + APPROVAL_WINDOW,
                status: Status::Staged,
            },
        );
        keep_alive(&env);
        Staged { id, supplier_id, amount }.publish(&env);
        Ok(id)
    }

    /// Drops a payment that has not been paid and frees its invoice number.
    pub fn cancel(env: Env, id: u64) -> Result<(), Error> {
        operator(&env).require_auth();
        let mut payment = staged_payment(&env, id)?;
        payment.status = Status::Cancelled;
        save(&env, &Key::Payment(id), &payment);
        env.storage().persistent().remove(&Key::Invoice(
            payment.supplier_id,
            normalise(&env, &payment.invoice)?,
        ));
        Cancelled { id }.publish(&env);
        Ok(())
    }

    // ---- The approver: everything that matters --------------------------

    /// Pays a lined-up payment, if the phone's signature fits it exactly and
    /// the vault's rules still allow it.
    pub fn pay(env: Env, id: u64, signature: Signature) -> Result<(), Error> {
        let mut payment = staged_payment(&env, id)?;
        if env.ledger().timestamp() > payment.expires_at {
            return Err(Error::Expired);
        }
        let supplier = active_supplier(&env, payment.supplier_id)?;
        verify(&env, &message::pay(&env, id, &payment, &supplier), &signature);

        // Limits may have been lowered since the payment was lined up.
        let limits = limits(&env);
        if payment.amount > limits.per_payment {
            return Err(Error::OverPaymentLimit);
        }
        let spent = spent_today(&env)
            .checked_add(payment.amount)
            .ok_or(Error::OverDailyLimit)?;
        if spent > limits.per_day {
            return Err(Error::OverDailyLimit);
        }

        payment.status = Status::Paid;
        save(&env, &Key::Payment(id), &payment);
        save(&env, &Key::Spent(today(&env)), &spent);
        keep_alive(&env);

        TokenClient::new(&env, &get(&env, &Key::Token)).transfer(
            &env.current_contract_address(),
            &supplier.pay_to,
            &payment.amount,
        );
        Paid {
            id,
            supplier_id: payment.supplier_id,
            pay_to: supplier.pay_to,
            amount: payment.amount,
        }
        .publish(&env);
        Ok(())
    }

    pub fn add_supplier(
        env: Env,
        name: String,
        pay_to: Address,
        signature: Signature,
    ) -> Result<u32, Error> {
        check_name(&name)?;
        let supplier = Supplier { name, pay_to, active: true };
        let nonce = use_nonce(&env);
        verify(&env, &message::add_supplier(&env, nonce, &supplier), &signature);

        let id: u32 = get::<u32>(&env, &Key::SupplierCount) + 1;
        claim_address(&env, &supplier.pay_to, id)?;
        env.storage().instance().set(&Key::SupplierCount, &id);
        put_supplier(&env, id, &supplier);
        Ok(id)
    }

    /// Changes a supplier's name or address, or brings back a removed one. The id
    /// stays the same, so invoice numbers already used stay used.
    pub fn update_supplier(
        env: Env,
        id: u32,
        name: String,
        pay_to: Address,
        signature: Signature,
    ) -> Result<(), Error> {
        check_name(&name)?;
        find_supplier(&env, id)?;
        let supplier = Supplier { name, pay_to, active: true };
        let nonce = use_nonce(&env);
        verify(&env, &message::update_supplier(&env, nonce, id, &supplier), &signature);
        claim_address(&env, &supplier.pay_to, id)?;
        put_supplier(&env, id, &supplier);
        Ok(())
    }

    pub fn remove_supplier(env: Env, id: u32, signature: Signature) -> Result<(), Error> {
        let mut supplier = active_supplier(&env, id)?;
        let nonce = use_nonce(&env);
        verify(&env, &message::remove_supplier(&env, nonce, id, &supplier), &signature);
        supplier.active = false;
        put_supplier(&env, id, &supplier);
        Ok(())
    }

    pub fn set_limits(env: Env, limits: Limits, signature: Signature) -> Result<(), Error> {
        check_limits(&limits)?;
        let nonce = use_nonce(&env);
        verify(&env, &message::set_limits(&env, nonce, &limits), &signature);
        env.storage().instance().set(&Key::Limits, &limits);
        LimitsChanged {
            per_payment: limits.per_payment,
            per_day: limits.per_day,
        }
        .publish(&env);
        Ok(())
    }

    // ---- Reading --------------------------------------------------------

    pub fn overview(env: Env) -> Overview {
        Overview {
            operator: operator(&env),
            token: get(&env, &Key::Token),
            approver: get(&env, &Key::Approver),
            limits: limits(&env),
            nonce: get(&env, &Key::Nonce),
            supplier_count: get(&env, &Key::SupplierCount),
            payment_count: get(&env, &Key::PaymentCount),
            spent_today: spent_today(&env),
        }
    }

    /// Suppliers `start..start + count`, including removed ones. Ids start at 1.
    pub fn suppliers(env: Env, start: u32, count: u32) -> Vec<Supplier> {
        let last: u32 = get(&env, &Key::SupplierCount);
        let mut out = Vec::new(&env);
        for id in start.max(1)..=last.min(start.saturating_add(count).saturating_sub(1)) {
            if let Ok(supplier) = find_supplier(&env, id) {
                out.push_back(supplier);
            }
        }
        out
    }

    pub fn payment(env: Env, id: u64) -> Result<Payment, Error> {
        find_payment(&env, id)
    }

    /// The live or paid payment that already uses this invoice number, if any.
    pub fn invoice_payment(
        env: Env,
        supplier_id: u32,
        invoice: String,
    ) -> Result<Option<u64>, Error> {
        let key = Key::Invoice(supplier_id, normalise(&env, &invoice)?);
        Ok(env.storage().persistent().get(&key))
    }

    /// The exact bytes the phone must sign for a lined-up payment.
    pub fn pay_message(env: Env, id: u64) -> Result<Bytes, Error> {
        let payment = staged_payment(&env, id)?;
        let supplier = active_supplier(&env, payment.supplier_id)?;
        Ok(message::pay(&env, id, &payment, &supplier))
    }
}

/// Traps if the signature does not fit.
fn verify(env: &Env, message: &Bytes, signature: &Signature) {
    env.crypto().ml_dsa_44_verify(
        &get(env, &Key::Approver),
        message,
        signature,
        &Bytes::from_slice(env, message::CONTEXT),
    );
}

/// Returns the current nonce and moves it on. A failed call rolls this back.
fn use_nonce(env: &Env) -> u64 {
    let nonce: u64 = get(env, &Key::Nonce);
    env.storage().instance().set(&Key::Nonce, &(nonce + 1));
    keep_alive(env);
    nonce
}

fn check_limits(limits: &Limits) -> Result<(), Error> {
    if limits.per_payment <= 0 || limits.per_day < limits.per_payment {
        return Err(Error::BadLimits);
    }
    Ok(())
}

fn check_name(name: &String) -> Result<(), Error> {
    if name.is_empty() || name.len() > MAX_NAME {
        return Err(Error::BadName);
    }
    Ok(())
}

/// "inv-001", "INV 001" and "INV/001" are the same invoice.
fn normalise(env: &Env, invoice: &String) -> Result<Bytes, Error> {
    let length = invoice.len();
    if length > MAX_INVOICE {
        return Err(Error::BadInvoiceNumber);
    }
    let mut buffer = [0u8; MAX_INVOICE as usize];
    let text = &mut buffer[..length as usize];
    invoice.copy_into_slice(text);

    let mut out = Bytes::new(env);
    for byte in text.iter() {
        if byte.is_ascii_alphanumeric() {
            out.push_back(byte.to_ascii_uppercase());
        }
    }
    if out.is_empty() {
        return Err(Error::BadInvoiceNumber);
    }
    Ok(out)
}

/// For values the constructor always sets.
fn get<T: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(env: &Env, key: &Key) -> T {
    env.storage().instance().get(key).unwrap()
}

fn operator(env: &Env) -> Address {
    get(env, &Key::Operator)
}

fn limits(env: &Env) -> Limits {
    get(env, &Key::Limits)
}

fn today(env: &Env) -> u64 {
    env.ledger().timestamp() / DAY
}

fn spent_today(env: &Env) -> i128 {
    env.storage()
        .persistent()
        .get(&Key::Spent(today(env)))
        .unwrap_or(0)
}

fn find_supplier(env: &Env, id: u32) -> Result<Supplier, Error> {
    env.storage()
        .persistent()
        .get(&Key::Supplier(id))
        .ok_or(Error::UnknownSupplier)
}

fn active_supplier(env: &Env, id: u32) -> Result<Supplier, Error> {
    let supplier = find_supplier(env, id)?;
    if !supplier.active {
        return Err(Error::SupplierRemoved);
    }
    Ok(supplier)
}

/// An address belongs to one supplier for good, even after they are removed or
/// move. Otherwise a paid invoice could be paid again under a second supplier id.
fn claim_address(env: &Env, pay_to: &Address, id: u32) -> Result<(), Error> {
    let key = Key::Owner(pay_to.clone());
    match env.storage().persistent().get::<_, u32>(&key) {
        Some(owner) if owner != id => Err(Error::AddressTaken),
        _ => {
            save(env, &key, &id);
            Ok(())
        }
    }
}

fn put_supplier(env: &Env, id: u32, supplier: &Supplier) {
    save(env, &Key::Supplier(id), supplier);
    SupplierChanged {
        supplier_id: id,
        active: supplier.active,
    }
    .publish(env);
}

fn find_payment(env: &Env, id: u64) -> Result<Payment, Error> {
    env.storage()
        .persistent()
        .get(&Key::Payment(id))
        .ok_or(Error::UnknownPayment)
}

fn staged_payment(env: &Env, id: u64) -> Result<Payment, Error> {
    let payment = find_payment(env, id)?;
    if payment.status != Status::Staged {
        return Err(Error::NotStaged);
    }
    Ok(payment)
}

/// Persistent entries that run out of time are archived, not deleted, so an old
/// invoice number can never quietly become free again.
fn save<T: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &Key, value: &T) {
    let store = env.storage().persistent();
    store.set(key, value);
    store.extend_ttl(key, TTL_LOW, TTL_HIGH);
}

fn keep_alive(env: &Env) {
    env.storage().instance().extend_ttl(TTL_LOW, TTL_HIGH);
}
