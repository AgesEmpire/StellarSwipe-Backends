/** Profile fields that count toward completion. Each one is worth the same share. */
export const PROFILE_COMPLETION_FIELDS = [
  'avatar',
  'bio',
  'interests',
  'location',
  'photos',
] as const;

export type ProfileCompletionField = (typeof PROFILE_COMPLETION_FIELDS)[number];

/** Profiles scoring below this percentage are flagged so clients can prompt the user. */
export const PROFILE_COMPLETION_FLAG_THRESHOLD = 50;

export interface ProfileCompletion {
  /** Share of completion fields filled, 0-100. */
  percentage: number;
  /** True when `percentage` is below PROFILE_COMPLETION_FLAG_THRESHOLD. */
  flagged: boolean;
  missingFields: ProfileCompletionField[];
}

/** Derives the completion score from which fields are filled. */
export function computeProfileCompletion(
  filled: Record<ProfileCompletionField, boolean>,
): ProfileCompletion {
  const missingFields = PROFILE_COMPLETION_FIELDS.filter((field) => !filled[field]);
  const filledCount = PROFILE_COMPLETION_FIELDS.length - missingFields.length;
  const percentage = Math.round((filledCount / PROFILE_COMPLETION_FIELDS.length) * 100);

  return {
    percentage,
    flagged: percentage < PROFILE_COMPLETION_FLAG_THRESHOLD,
    missingFields,
  };
}
