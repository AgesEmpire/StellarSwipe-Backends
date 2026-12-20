import { BadRequestException } from '@nestjs/common';
import { ActivityType } from './entities/activity.entity';

/**
 * Centrally shared registry of activity-feed event types and their payload
 * schemas. Every event ingested through `ActivityService.log()` is validated
 * against the schema registered for its type; unknown types and payloads that
 * do not match the registered shape are rejected explicitly.
 */

export type ActivityPayloadFieldType = 'string' | 'number' | 'boolean';

export interface ActivityPayloadFieldSchema {
  type: ActivityPayloadFieldType;
  required?: boolean;
}

export type ActivityPayloadSchema = Record<string, ActivityPayloadFieldSchema>;

export interface ActivityEventDefinition {
  type: ActivityType;
  description: string;
  payload: ActivityPayloadSchema;
}

export const ACTIVITY_EVENT_REGISTRY: Readonly<
  Record<ActivityType, ActivityEventDefinition>
> = {
  [ActivityType.TRADE_EXECUTED]: {
    type: ActivityType.TRADE_EXECUTED,
    description: 'A trade was executed for the user',
    payload: {
      pair: { type: 'string', required: true },
      amount: { type: 'number', required: true },
      price: { type: 'number', required: true },
      side: { type: 'string' },
    },
  },
  [ActivityType.SIGNAL_FOLLOWED]: {
    type: ActivityType.SIGNAL_FOLLOWED,
    description: 'The user followed a trading signal',
    payload: {
      signalId: { type: 'string', required: true },
      signalName: { type: 'string' },
    },
  },
  [ActivityType.FOLLOW_SIGNAL]: {
    type: ActivityType.FOLLOW_SIGNAL,
    description: 'The user started following a signal provider',
    payload: {
      signalId: { type: 'string', required: true },
      signalName: { type: 'string' },
    },
  },
  [ActivityType.SWIPE_RIGHT]: {
    type: ActivityType.SWIPE_RIGHT,
    description: 'The user swiped right on a signal',
    payload: {
      asset: { type: 'string', required: true },
      signalId: { type: 'string' },
    },
  },
  [ActivityType.SWIPE_LEFT]: {
    type: ActivityType.SWIPE_LEFT,
    description: 'The user swiped left on a signal',
    payload: {
      asset: { type: 'string', required: true },
      signalId: { type: 'string' },
    },
  },
  [ActivityType.UPDATE_SETTINGS]: {
    type: ActivityType.UPDATE_SETTINGS,
    description: 'The user updated their settings',
    payload: {
      field: { type: 'string' },
    },
  },
};

export function isRegisteredActivityType(
  type: unknown,
): type is ActivityType {
  return (
    typeof type === 'string' &&
    Object.prototype.hasOwnProperty.call(ACTIVITY_EVENT_REGISTRY, type)
  );
}

export function getActivityEventDefinition(
  type: ActivityType,
): ActivityEventDefinition {
  if (!isRegisteredActivityType(type)) {
    throw new BadRequestException(
      `Unsupported activity event type: ${String(type)}`,
    );
  }
  return ACTIVITY_EVENT_REGISTRY[type];
}

/**
 * Validate an activity payload against the schema registered for `type`.
 * Throws `BadRequestException` for unknown types, missing required fields,
 * wrongly typed fields and unexpected fields.
 */
export function validateActivityPayload(
  type: ActivityType,
  payload: unknown,
): Record<string, unknown> {
  const definition = getActivityEventDefinition(type);

  if (payload === undefined || payload === null) {
    const missing = Object.entries(definition.payload)
      .filter(([, field]) => field.required)
      .map(([name]) => name);
    if (missing.length > 0) {
      throw new BadRequestException(
        `Invalid payload for activity type ${type}: missing required field(s) ${missing.join(', ')}`,
      );
    }
    return {};
  }

  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new BadRequestException(
      `Invalid payload for activity type ${type}: expected an object`,
    );
  }

  const record = payload as Record<string, unknown>;
  const schema = definition.payload;

  for (const [name, field] of Object.entries(schema)) {
    const value = record[name];
    if (value === undefined || value === null) {
      if (field.required) {
        throw new BadRequestException(
          `Invalid payload for activity type ${type}: missing required field "${name}"`,
        );
      }
      continue;
    }
    if (typeof value !== field.type) {
      throw new BadRequestException(
        `Invalid payload for activity type ${type}: field "${name}" must be of type ${field.type}`,
      );
    }
  }

  const unexpected = Object.keys(record).filter(
    (name) => !Object.prototype.hasOwnProperty.call(schema, name),
  );
  if (unexpected.length > 0) {
    throw new BadRequestException(
      `Invalid payload for activity type ${type}: unexpected field(s) ${unexpected.join(', ')}`,
    );
  }

  return record;
}
