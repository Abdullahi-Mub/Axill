use soroban_sdk::{contracterror, contractevent, contracttype, Address, BytesN, String};

/// ML-DSA-44 public key and signature, as encoded by FIPS 204.
pub type ApproverKey = BytesN<1312>;
pub type Signature = BytesN<2420>;

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Supplier {
    pub name: String,
    pub pay_to: Address,
    pub active: bool,
}

/// Amounts are in the token's smallest unit (USDC on Stellar has 7 decimals).
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Limits {
    pub per_payment: i128,
    pub per_day: i128,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Status {
    Staged = 0,
    Paid = 1,
    Cancelled = 2,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Payment {
    pub supplier_id: u32,
    pub amount: i128,
    pub invoice: String,
    /// Unix time after which the phone's approval is no longer accepted.
    pub expires_at: u64,
    pub status: Status,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Overview {
    pub operator: Address,
    pub token: Address,
    pub approver: ApproverKey,
    pub limits: Limits,
    /// Must be signed into the next supplier or limit change.
    pub nonce: u64,
    pub supplier_count: u32,
    pub payment_count: u64,
    pub spent_today: i128,
}

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u32)]
pub enum Error {
    BadLimits = 1,
    BadName = 2,
    BadInvoiceNumber = 3,
    BadAmount = 4,
    UnknownSupplier = 5,
    SupplierRemoved = 6,
    DuplicateInvoice = 7,
    OverPaymentLimit = 8,
    OverDailyLimit = 9,
    UnknownPayment = 10,
    NotStaged = 11,
    Expired = 12,
    AddressTaken = 13,
}

#[contractevent]
pub struct Staged {
    #[topic]
    pub id: u64,
    #[topic]
    pub supplier_id: u32,
    pub amount: i128,
}

#[contractevent]
pub struct Paid {
    #[topic]
    pub id: u64,
    #[topic]
    pub supplier_id: u32,
    pub pay_to: Address,
    pub amount: i128,
}

#[contractevent]
pub struct Cancelled {
    #[topic]
    pub id: u64,
}

#[contractevent]
pub struct SupplierChanged {
    #[topic]
    pub supplier_id: u32,
    pub active: bool,
}

#[contractevent]
pub struct LimitsChanged {
    pub per_payment: i128,
    pub per_day: i128,
}
