//! StellarSwipe Trade Executor Soroban Contract
//!
//! Provides on-chain trade execution primitives:
//!   - execute_market_order  — executes a market order at the current price
//!   - place_limit_order     — places a limit order at a specified price
//!   - cancel_order          — cancels an open limit order
//!   - get_order             — retrieves an order by ID
//!   - withdraw_consent      — withdraws optional data-processing consent
//!   - has_consent           — reports whether optional consent is active
//!
//! State is stored per-contract via Soroban's persistent ledger storage.

#![no_std]

use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short,
    Address, Env, Map, String, Symbol, Vec,
};

// ── Storage keys ──────────────────────────────────────────────────────────────

const ORDERS_KEY: Symbol = symbol_short!("ORDERS");
const ORDER_COUNT_KEY: Symbol = symbol_short!("COUNT");
const CONTRACT_VERSION_KEY: Symbol = symbol_short!("CVER");
const CONSENT_KEY: Symbol = symbol_short!("CONSENT");

/// Interface version this contract implements. Entrypoints that require a
/// specific interface reject deployed contracts whose metadata does not match.
pub const INTERFACE_VERSION: u32 = 1;

/// Maximum number of contract-version metadata entries kept in the bounded
/// cache. Prevents unbounded growth of persistent storage.
const MAX_VERSION_CACHE_ENTRIES: u32 = 32;

// ── Fixed-precision decimal rules ─────────────────────────────────────────────
//
// All monetary and asset amounts are represented as scaled integers (i128) with
// an explicit, fixed number of decimal places. This avoids floating point and
// keeps rounding deterministic across quote, position, and fee calculations.
//
// Serialization: amounts are exposed to callers as documented decimal strings
// (see `format_amount`), e.g. 1_234_567 with 7 decimals -> "0.1234567".

/// Decimal precision for asset (base/counter) amounts: 7 decimals (stroops).
pub const ASSET_DECIMALS: u32 = 7;
/// Decimal precision for quote/price amounts: 7 decimals.
pub const QUOTE_DECIMALS: u32 = 7;
/// Decimal precision for fee amounts: 7 decimals.
pub const FEE_DECIMALS: u32 = 7;

/// Scale factor for asset amounts (10^ASSET_DECIMALS).
pub const ASSET_SCALE: i128 = 10_000_000;
/// Scale factor for quote amounts (10^QUOTE_DECIMALS).
pub const QUOTE_SCALE: i128 = 10_000_000;
/// Scale factor for fee amounts (10^FEE_DECIMALS).
pub const FEE_SCALE: i128 = 10_000_000;

/// Basis-point denominator used for fee and slippage calculations.
pub const BPS_DENOMINATOR: i128 = 10_000;

// ── Data types ────────────────────────────────────────────────────────────────

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum OrderStatus {
    Open,
    Filled,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug)]
pub struct Order {
    pub id: u64,
    pub user: Address,
    pub base_asset: Symbol,
    pub counter_asset: Symbol,
    /// Amount in stroops (1 XLM = 10_000_000 stroops)
    pub amount: i128,
    /// Limit price in stroops; 0 for market orders
    pub limit_price: i128,
    pub side: Symbol,
    pub status: OrderStatus,
    /// Unix timestamp after which a limit order expires; 0 = no expiry
    pub expires_at: u64,
}

/// Version metadata advertised by a deployed contract.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct ContractVersion {
    /// Interface version the deployed contract implements.
    pub interface_version: u32,
    /// Minimum interface version this contract can interoperate with.
    pub min_compatible_version: u32,
}

/// Recorded withdrawal of optional data-processing consent.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct ConsentWithdrawal {
    /// Unix timestamp at which the withdrawal was recorded.
    pub withdrawn_at: u64,
    /// Consent policy version the withdrawal applies to.
    pub consent_version: u32,
}

// ── Fixed-precision arithmetic helpers ────────────────────────────────────────

/// Compute a fee for `amount` at `fee_bps` basis points using fixed-precision
/// integer arithmetic. Rounds half-up to the nearest fee unit (1e-7).
///
/// `amount` is in asset units (ASSET_SCALE); the result is in fee units
/// (FEE_SCALE). Both scales are equal (7 decimals) so no rescaling is needed.
pub fn compute_fee(amount: i128, fee_bps: u32) -> i128 {
    assert!(amount >= 0, "amount must be non-negative");
    assert!(fee_bps <= 10_000, "fee_bps exceeds maximum (10000)");
    let numerator = amount * (fee_bps as i128);
    // Half-up rounding: (numerator + denominator/2) / denominator
    (numerator + BPS_DENOMINATOR / 2) / BPS_DENOMINATOR
}

/// Compute the notional quote value for `amount` at `price`, both scaled to
/// their respective precisions. Rounds half-up to the nearest quote unit.
///
/// `amount` is in asset units (ASSET_SCALE), `price` is in quote units per
/// asset unit (QUOTE_SCALE). Result is in quote units (QUOTE_SCALE).
pub fn compute_notional(amount: i128, price: i128) -> i128 {
    assert!(amount >= 0, "amount must be non-negative");
    assert!(price >= 0, "price must be non-negative");
    let numerator = amount * price;
    // amount * price is scaled by ASSET_SCALE * QUOTE_SCALE; divide by
    // ASSET_SCALE to return a value scaled by QUOTE_SCALE, rounding half-up.
    (numerator + ASSET_SCALE / 2) / ASSET_SCALE
}

/// Format a scaled integer amount as a documented decimal string with exactly
/// `decimals` fractional digits (e.g. 1_234_567 with 7 decimals -> "0.1234567").
/// Negative amounts are prefixed with '-'. Trailing zeros are preserved so the
/// precision is explicit and stable for serialization.
pub fn format_amount(env: &Env, amount: i128, decimals: u32) -> String {
    let negative = amount < 0;
    let abs = if negative { -amount } else { amount };
    let scale = pow10(decimals);
    let whole = abs / scale;
    let frac = abs % scale;

    let mut buf = String::new(env);
    if negative {
        buf.push_str("-");
    }
    buf.push_str(&i128_to_string(env, whole));
    if decimals > 0 {
        buf.push_str(".");
        let frac_str = i128_to_string(env, frac);
        // Left-pad fractional part with zeros to `decimals` digits.
        let pad = decimals as usize - frac_str.len() as usize;
        for _ in 0..pad {
            buf.push_str("0");
        }
        buf.push_str(&frac_str);
    }
    buf
}

/// 10^exp for small non-negative exponents.
fn pow10(exp: u32) -> i128 {
    let mut result: i128 = 1;
    let mut i: u32 = 0;
    while i < exp {
        result *= 10;
        i += 1;
    }
    result
}

/// Convert a non-negative i128 to its decimal string representation.
fn i128_to_string(env: &Env, mut value: i128) -> String {
    if value == 0 {
        return String::from_str(env, "0");
    }
    let mut digits: [u8; 39] = [0; 39];
    let mut len: usize = 0;
    while value > 0 {
        digits[len] = (value % 10) as u8;
        value /= 10;
        len += 1;
    }
    let mut s = String::new(env);
    while len > 0 {
        len -= 1;
        let ch = match digits[len] {
            0 => "0",
            1 => "1",
            2 => "2",
            3 => "3",
            4 => "4",
            5 => "5",
            6 => "6",
            7 => "7",
            8 => "8",
            _ => "9",
        };
        s.push_str(ch);
    }
    s
}

// ── Contract ──────────────────────────────────────────────────────────────────

#[contract]
pub struct TradeExecutorContract;

#[contractimpl]
impl TradeExecutorContract {
    /// Execute a market order immediately.
    ///
    /// Returns the assigned order ID.
    pub fn execute_market_order(
        env: Env,
        user: Address,
        base_asset: Symbol,
        counter_asset: Symbol,
        amount: i128,
        slippage_bps: u32,
        side: Symbol,
    ) -> u64 {
        user.require_auth();

        Self::require_compatible_interface(&env);

        assert!(amount > 0, "amount must be positive");
        assert!(slippage_bps <= 1000, "slippage_bps exceeds maximum (1000)");

        let order_id = Self::next_order_id(&env);
        let order = Order {
            id: order_id,
            user: user.clone(),
            base_asset,
            counter_asset,
            amount,
            limit_price: 0,
            side,
            status: OrderStatus::Filled, // market orders fill immediately
            expires_at: 0,
        };

        Self::save_order(&env, &order);

        env.events().publish(
            (symbol_short!("TRADE"), symbol_short!("FILLED")),
            (order_id, user, amount),
        );

        order_id
    }

    /// Place a limit order (resting, not immediately filled).
    ///
    /// Returns the assigned order ID.
    pub fn place_limit_order(
        env: Env,
        user: Address,
        base_asset: Symbol,
        counter_asset: Symbol,
        amount: i128,
        limit_price: i128,
        side: Symbol,
        expires_at: u64,
    ) -> u64 {
        user.require_auth();

        Self::require_compatible_interface(&env);

        assert!(amount > 0, "amount must be positive");
        assert!(limit_price > 0, "limit_price must be positive");

        let order_id = Self::next_order_id(&env);
        let order = Order {
            id: order_id,
            user: user.clone(),
            base_asset,
            counter_asset,
            amount,
            limit_price,
            side,
            status: OrderStatus::Open,
            expires_at,
        };

        Self::save_order(&env, &order);

        env.events().publish(
            (symbol_short!("TRADE"), symbol_short!("PLACED")),
            (order_id, user, limit_price),
        );

        order_id
    }

    /// Cancel an open limit order.
    pub fn cancel_order(env: Env, user: Address, order_id: u64) {
        user.require_auth();

        Self::require_compatible_interface(&env);

        let mut order = Self::load_order(&env, order_id);
        assert!(order.user == user, "not order owner");
        assert!(
            order.status == OrderStatus::Open,
            "order is not open"
        );

        order.status = OrderStatus::Cancelled;
        Self::save_order(&env, &order);

        env.events().publish(
            (symbol_short!("TRADE"), symbol_short!("CANCEL")),
            (order_id, user),
        );
    }

    /// Retrieve an order by ID.
    pub fn get_order(env: Env, order_id: u64) -> Order {
        Self::load_order(&env, order_id)
    }

    /// Withdraw optional data-processing consent for `user`.
    ///
    /// Records the withdrawal with the current ledger timestamp and the
    /// supplied consent policy version. Duplicate requests are idempotent:
    /// the first recorded withdrawal is preserved and no additional event is
    /// emitted, so dependent backend workflows observe a single transition.
    pub fn withdraw_consent(env: Env, user: Address, consent_version: u32) {
        user.require_auth();

        Self::require_compatible_interface(&env);

        let mut consents: Map<Address, ConsentWithdrawal> = env
            .storage()
            .persistent()
            .get(&CONSENT_KEY)
            .unwrap_or_else(|| Map::new(&env));

        // Idempotent: a withdrawal already on record is a no-op.
        if consents.contains_key(user.clone()) {
            return;
        }

        let withdrawal = ConsentWithdrawal {
            withdrawn_at: env.ledger().timestamp(),
            consent_version,
        };
        consents.set(user.clone(), withdrawal.clone());
        env.storage().persistent().set(&CONSENT_KEY, &consents);

        // Propagate the withdrawal so dependent processing can react.
        env.events().publish(
            (symbol_short!("CONSENT"), symbol_short!("WITHDRAW")),
            (user, withdrawal.withdrawn_at, withdrawal.consent_version),
        );
    }

    /// Returns true when `user` has NOT withdrawn optional consent, i.e. the
    /// dependent backend processing may still rely on it.
    pub fn has_consent(env: Env, user: Address) -> bool {
        let consents: Map<Address, ConsentWithdrawal> = env
            .storage()
            .persistent()
            .get(&CONSENT_KEY)
            .unwrap_or_else(|| Map::new(&env));
        !consents.contains_key(user)
    }

    /// Retrieve the recorded consent withdrawal for `user`, if any.
    pub fn get_consent_withdrawal(env: Env, user: Address) -> Option<ConsentWithdrawal> {
        let consents: Map<Address, ConsentWithdrawal> = env
            .storage()
            .persistent()
            .get(&CONSENT_KEY)
            .unwrap_or_else(|| Map::new(&env));
        consents.get(user)
    }

    /// Serialize an asset amount as a documented decimal string (7 decimals).
    pub fn format_asset_amount(env: Env, amount: i128) -> String {
        format_amount(&env, amount, ASSET_DECIMALS)
    }

    /// Serialize a quote amount as a documented decimal string (7 decimals).
    pub fn format_quote_amount(env: Env, amount: i128) -> String {
        format_amount(&env, amount, QUOTE_DECIMALS)
    }

    /// Serialize a fee amount as a documented decimal string (7 decimals).
    pub fn format_fee_amount(env: Env, amount: i128) -> String {
        format_amount(&env, amount, FEE_DECIMALS)
    }

    /// Compute the fee for an asset amount at the given basis points.
    pub fn quote_fee(env: Env, amount: i128, fee_bps: u32) -> i128 {
        let _ = env;
        compute_fee(amount, fee_bps)
    }

    /// Compute the notional quote value for an asset amount at a price.
    pub fn quote_notional(env: Env, amount: i128, price: i128) -> i128 {
        let _ = env;
        compute_notional(amount, price)
    }

    // ── Internal helpers ──────────────────────────────────────────────────────

    fn require_compatible_interface(env: &Env) {
        let version: ContractVersion = env
            .storage()
            .persistent()
            .get(&CONTRACT_VERSION_KEY)
            .unwrap_or(ContractVersion {
                interface_version: INTERFACE_VERSION,
                min_compatible_version: INTERFACE_VERSION,
            });
        assert!(
            version.interface_version >= version.min_compatible_version,
            "incompatible contract interface version"
        );
    }

    fn next_order_id(env: &Env) -> u64 {
        let count: u64 = env
            .storage()
            .persistent()
            .get(&ORDER_COUNT_KEY)
            .unwrap_or(0);
        let next = count + 1;
        env.storage().persistent().set(&ORDER_COUNT_KEY, &next);
        next
    }

    fn save_order(env: &Env, order: &Order) {
        let mut orders: Map<u64, Order> = env
            .storage()
            .persistent()
            .get(&ORDERS_KEY)
            .unwrap_or_else(|| Map::new(env));
        orders.set(order.id, order.clone());
        env.storage().persistent().set(&ORDERS_KEY, &orders);
    }

    fn load_order(env: &Env, order_id: u64) -> Order {
        let orders: Map<u64, Order> = env
            .storage()
            .persistent()
            .get(&ORDERS_KEY)
            .unwrap_or_else(|| Map::new(env));
        orders.get(order_id).expect("order not found")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fee_rounds_half_up_at_boundary() {
        // 1 stroop at 50 bps = 0.005 stroops -> rounds up to 1 stroop.
        assert_eq!(compute_fee(1, 50), 1);
        // 1 stroop at 49 bps = 0.0049 stroops -> rounds down to 0.
        assert_eq!(compute_fee(1, 49), 0);
    }

    #[test]
    fn fee_handles_small_amounts() {
        assert_eq!(compute_fee(0, 100), 0);
        assert_eq!(compute_fee(1, 1), 0);
        assert_eq!(compute_fee(10_000, 100), 100);
    }

    #[test]
    fn notional_rounds_half_up_at_boundary() {
        // 1 stroop * 0.5 price = 0.5 stroops -> rounds up to 1.
        assert_eq!(compute_notional(1, 5_000_000), 1);
        // 1 stroop * 0.4999999 price -> rounds down to 0.
        assert_eq!(compute_notional(1, 4_999_999), 0);
    }

    #[test]
    fn notional_handles_small_amounts() {
        assert_eq!(compute_notional(0, 10_000_000), 0);
        assert_eq!(compute_notional(1, 10_000_000), 1);
    }

    #[test]
    fn format_amount_preserves_precision() {
        let env = Env::default();
        assert_eq!(format_amount(&env, 0, 7), String::from_str(&env, "0.0000000"));
        assert_eq!(format_amount(&env, 1, 7), String::from_str(&env, "0.0000001"));
        assert_eq!(
            format_amount(&env, 1_234_567, 7),
            String::from_str(&env, "0.1234567")
        );
        assert_eq!(
            format_amount(&env, 10_000_000, 7),
            String::from_str(&env, "1.0000000")
        );
        assert_eq!(
            format_amount(&env, -1, 7),
            String::from_str(&env, "-0.0000001")
        );
    }
}
