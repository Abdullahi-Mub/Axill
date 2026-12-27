//! The exact bytes the offline phone signs.
//!
//! The vault never accepts these bytes from the caller. It rebuilds them from
//! its own storage and checks the signature against the result, so the supplier
//! name the person read on the phone must be the name stored here.
//!
//! Layout (integers big-endian, text prefixed with a u32 byte length):
//!
//! ```text
//! kind u8 | network id [32] | vault address text | body
//!
//! PAY              id u64 | expires u64 | supplier u32 | name | pay-to | amount i128 | invoice
//! ADD_SUPPLIER     nonce u64 | name | pay-to
//! UPDATE_SUPPLIER  nonce u64 | supplier u32 | name | pay-to
//! REMOVE_SUPPLIER  nonce u64 | supplier u32 | name | pay-to
//! SET_LIMITS       nonce u64 | per payment i128 | per day i128
//! ```
//!
//! `shared/message.ts` is the reader on the phone. Keep the two in step.

use soroban_sdk::{Address, Bytes, Env, String};

use crate::types::{Limits, Payment, Supplier};

/// ML-DSA context string. Stops a signature made for another app being used here.
pub const CONTEXT: &[u8] = b"countersign/v1";

const PAY: u8 = 1;
const ADD_SUPPLIER: u8 = 2;
const UPDATE_SUPPLIER: u8 = 3;
const REMOVE_SUPPLIER: u8 = 4;
const SET_LIMITS: u8 = 5;

struct Writer(Bytes);

impl Writer {
    fn new(env: &Env, kind: u8) -> Self {
        let mut bytes = Bytes::new(env);
        bytes.push_back(kind);
        bytes.append(&env.ledger().network_id().into());
        Writer(bytes).address(&env.current_contract_address())
    }

    fn raw(mut self, value: &[u8]) -> Self {
        self.0.extend_from_slice(value);
        self
    }

    fn u32(self, value: u32) -> Self {
        self.raw(&value.to_be_bytes())
    }

    fn u64(self, value: u64) -> Self {
        self.raw(&value.to_be_bytes())
    }

    fn i128(self, value: i128) -> Self {
        self.raw(&value.to_be_bytes())
    }

    fn text(self, value: &String) -> Self {
        let mut out = self.u32(value.len());
        out.0.append(&value.to_bytes());
        out
    }

    fn address(self, value: &Address) -> Self {
        self.text(&value.to_string())
    }
}

pub fn pay(env: &Env, id: u64, payment: &Payment, supplier: &Supplier) -> Bytes {
    Writer::new(env, PAY)
        .u64(id)
        .u64(payment.expires_at)
        .u32(payment.supplier_id)
        .text(&supplier.name)
        .address(&supplier.pay_to)
        .i128(payment.amount)
        .text(&payment.invoice)
        .0
}

pub fn add_supplier(env: &Env, nonce: u64, supplier: &Supplier) -> Bytes {
    Writer::new(env, ADD_SUPPLIER)
        .u64(nonce)
        .text(&supplier.name)
        .address(&supplier.pay_to)
        .0
}

pub fn update_supplier(env: &Env, nonce: u64, id: u32, supplier: &Supplier) -> Bytes {
    existing_supplier(env, UPDATE_SUPPLIER, nonce, id, supplier)
}

pub fn remove_supplier(env: &Env, nonce: u64, id: u32, supplier: &Supplier) -> Bytes {
    existing_supplier(env, REMOVE_SUPPLIER, nonce, id, supplier)
}

fn existing_supplier(env: &Env, kind: u8, nonce: u64, id: u32, supplier: &Supplier) -> Bytes {
    Writer::new(env, kind)
        .u64(nonce)
        .u32(id)
        .text(&supplier.name)
        .address(&supplier.pay_to)
        .0
}

pub fn set_limits(env: &Env, nonce: u64, limits: &Limits) -> Bytes {
    Writer::new(env, SET_LIMITS)
        .u64(nonce)
        .i128(limits.per_payment)
        .i128(limits.per_day)
        .0
}
