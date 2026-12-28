// The commercial rules in one place: which plans there are, and what each allows. The code around
// it only applies them.
//
// PLACEHOLDERS. Nobody has decided the numbers below. They are here so that the rest can be built
// and tested. As long as `isPlaceholder` is true, no live payment can be started (stripe-settings.ts).

export type PlanKey = 'individual' | 'frequent_creator' | 'team';

export interface Plan {
  key: PlanKey;
  name: string;
  // New videos in one paid period. Corrections and other formats of a video do not count.
  videosPerPeriod: number;
}

export interface CommercialPolicy {
  // Written beside every video, so that it can be told later which rules allowed it.
  version: string;
  isPlaceholder: boolean;
  plans: readonly Plan[];
  // How long a workspace can go on making videos after a renewal could not be paid.
  graceDays: number;
}

export const COMMERCIAL_POLICY: CommercialPolicy = {
  version: 'placeholder-1',
  isPlaceholder: true,
  plans: [
    { key: 'individual', name: 'Individual', videosPerPeriod: 4 },
    { key: 'frequent_creator', name: 'Frequent creator', videosPerPeriod: 12 },
    { key: 'team', name: 'Team', videosPerPeriod: 40 },
  ],
  graceDays: 7,
};

export function findPlan(policy: CommercialPolicy, key: string | null): Plan | null {
  return policy.plans.find((plan) => plan.key === key) ?? null;
}
