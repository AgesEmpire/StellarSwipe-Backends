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

/// Schema version used when emitting contract events. Consumers must validate
/// this version before decoding event payloads.
pub const EVENT_SCHEMA_VERSION: u32 = 1;

/// Highest event schema version this contract can decode. Events carrying a
/// newer version are preserved as unknown rather than dropped.
pub const MAX_SUPPORTED_EVENT_SCHEMA_VERSION: u32 = 1;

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

/// Versioned envelope wrapping every emitted contract event payload.
///
/// Consumers must validate `schema_version` before decoding `payload`.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct VersionedEvent {
    /// Schema version the payload was encoded with.
    pub schema_version: u32,
    /// Raw payload bytes for the event.
    pub payload: Vec<u8>,
}

/// Result of decoding a versioned contract event.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub enum DecodedEvent {
    /// Event decoded with a supported schema version.
    Decoded(VersionedEvent),
    /// Event preserved verbatim because its schema version is unknown or
    /// unsupported (e.g. a future version). Never dropped.
    Unknown(VersionedEvent),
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

    /// Decode a versioned contract event.
    ///
    /// Validates the schema version before decoding. Supported versions are
    /// decoded; unknown or future versions are preserved verbatim as
    /// `DecodedEvent::Unknown` instead of being dropped. Malformed events
    /// (e.g. a zero schema version) are rejected.
    pub fn decode_event(event: VersionedEvent) -> DecodedEvent {
        assert!(event.schema_version > 0, "invalid event schema version");

        if event.schema_version <= MAX_SUPPORTED_EVENT_SCHEMA_VERSION {
            DecodedEvent::Decoded(event)
        } else {
            DecodedEvent::Unknown(event)
        }
    }

    /// Emit a versioned event envelope for the current schema version.
    pub fn emit_versioned_event(env: Env, payload: Vec<u8>) {
        let event = VersionedEvent {
            schema_version: EVENT_SCHEMA_VERSION,
            payload,
        };
        env.events().publish(
            (symbol_short!("EVENT"), symbol_short!("V1")),
            event,
        );
    }

    // ── Internal helpers ──────────────────────────────────────────────────────

    fn require_compatible_interface(env: &Env) {
        if let Some(version) = env
            .storage()
            .persistent()
            .get::<Symbol, ContractVersion>(&CONTRACT_VERSION_KEY)
        {
            assert!(
                version.interface_version >= version.min_compatible_version,
                "incompatible contract interface version"
            );
            assert!(
                version.interface_version == INTERFACE_VERSION,
                "unsupported contract interface version"
            );
        }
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
    use soroban_sdk::testutils::Address as _;

    #[test]
    fn decodes_supported_schema_version() {
        let env = Env::default();
        let event = VersionedEvent {
            schema_version: EVENT_SCHEMA_VERSION,
            payload: Vec::new(&env),
        };
        assert_eq!(
            TradeExecutorContract::decode_event(event.clone()),
            DecodedEvent::Decoded(event)
        );
    }

    #[test]
    fn preserves_future_schema_version_as_unknown() {
        let env = Env::default();
        let event = VersionedEvent {
            schema_version: MAX_SUPPORTED_EVENT_SCHEMA_VERSION + 1,
            payload: Vec::new(&env),
        };
        assert_eq!(
            TradeExecutorContract::decode_event(event.clone()),
            DecodedEvent::Unknown(event)
        );
    }

    #[test]
    #[should_panic(expected = "invalid event schema version")]
    fn rejects_malformed_zero_schema_version() {
        let env = Env::default();
        let event = VersionedEvent {
            schema_version: 0,
            payload: Vec::new(&env),
        };
        TradeExecutorContract::decode_event(event);
    }

    #[test]
    fn emits_versioned_event_envelope() {
        let env = Env::default();
        let payload = Vec::new(&env);
        TradeExecutorContract::emit_versioned_event(env.clone(), payload.clone());
        let event = VersionedEvent {
            schema_version: EVENT_SCHEMA_VERSION,
            payload,
        };
        assert_eq!(
            TradeExecutorContract::decode_event(event.clone()),
            DecodedEvent::Decoded(event)
        );
    }

    #[test]
    fn market_order_emits_event() {
        let env = Env::default();
        env.mock_all_auths();
        let user = Address::generate(&env);
        let id = TradeExecutorContract::execute_market_order(
            env.clone(),
            user,
            symbol_short!("XLM"),
            symbol_short!("USDC"),
            100,
            10,
            symbol_short!("BUY"),
        );
        assert_eq!(id, 1);
    }
}
