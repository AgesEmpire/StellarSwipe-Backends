import { BadRequestException } from '@nestjs/common';
import { AchievementCriteria } from './entities/achievement.entity';

export const SUPPORTED_CRITERIA_TYPES = [
  'trade_count',
  'win_streak',
  'signal_count',
  'signal_copies',
  'position_hold_days',
  'profitable_month',
  'custom',
] as const;

export type AchievementRuleDefinition = {
  key?: string;
  name?: string;
  description?: string;
  criteria?: AchievementCriteria | Record<string, unknown>;
  rarity?: string;
};

export type AchievementRuleValidationResult = {
  valid: boolean;
  errors: string[];
};

const REQUIRED_FIELDS: (keyof AchievementRuleDefinition)[] = [
  'key',
  'name',
  'description',
  'criteria',
];

const NUMERIC_THRESHOLD_FIELDS: Record<string, string> = {
  trade_count: 'count',
  win_streak: 'streak',
  signal_count: 'count',
  signal_copies: 'copies',
  position_hold_days: 'days',
  custom: 'threshold',
};

/**
 * Validates an achievement rule definition before it is published.
 * Returns actionable, field-scoped error messages instead of throwing.
 */
export function validateAchievementRule(
  rule: AchievementRuleDefinition | null | undefined,
): AchievementRuleValidationResult {
  const errors: string[] = [];

  if (!rule || typeof rule !== 'object') {
    return { valid: false, errors: ['Achievement rule definition is required'] };
  }

  for (const field of REQUIRED_FIELDS) {
    const value = rule[field];
    if (value === undefined || value === null || value === '') {
      errors.push(`Missing required field: ${field}`);
    }
  }

  const criteria = rule.criteria as Record<string, unknown> | undefined;

  if (criteria !== undefined && criteria !== null) {
    if (typeof criteria !== 'object' || Array.isArray(criteria)) {
      errors.push('criteria must be an object');
    } else {
      const type = criteria.type;

      if (typeof type !== 'string' || type.length === 0) {
        errors.push('criteria.type is required');
      } else if (
        !(SUPPORTED_CRITERIA_TYPES as readonly string[]).includes(type)
      ) {
        errors.push(
          `Unsupported criteria type "${type}". Supported types: ${SUPPORTED_CRITERIA_TYPES.join(', ')}`,
        );
      } else {
        const thresholdField = NUMERIC_THRESHOLD_FIELDS[type];
        if (thresholdField) {
          const threshold = criteria[thresholdField];
          if (threshold === undefined || threshold === null) {
            errors.push(
              `criteria.${thresholdField} is required for type "${type}"`,
            );
          } else if (
            typeof threshold !== 'number' ||
            !Number.isFinite(threshold) ||
            threshold <= 0
          ) {
            errors.push(
              `criteria.${thresholdField} must be a positive number for type "${type}"`,
            );
          }
        }

        if (type === 'custom') {
          const key = criteria.key;
          if (typeof key !== 'string' || key.trim().length === 0) {
            errors.push('criteria.key is required for type "custom"');
          }
        }
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Throws a BadRequestException carrying all validation errors when a rule is invalid.
 */
export function assertValidAchievementRule(
  rule: AchievementRuleDefinition | null | undefined,
): void {
  const { valid, errors } = validateAchievementRule(rule);
  if (!valid) {
    throw new BadRequestException({
      message: 'Invalid achievement rule definition',
      errors,
    });
  }
}
