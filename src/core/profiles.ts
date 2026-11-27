import type { Profile, TicketSpec } from './types.ts';

export const DEFAULT_PROFILES: readonly Profile[] = [
  { id: 'cheap', tier: 'cheap', capabilities: ['coding', 'shell'] },
  { id: 'standard', tier: 'standard', capabilities: ['coding', 'shell', 'git'] },
  { id: 'strong', tier: 'strong', capabilities: ['coding', 'shell', 'git', 'review'] },
];

const TIER_ORDER: Readonly<Record<Profile['tier'], number>> = { cheap: 0, standard: 1, strong: 2 };

export function eligibleProfiles(ticket: TicketSpec, profiles: readonly Profile[]): Profile[] {
  const preferred = ticket.profiles
    ? ticket.profiles.flatMap((id) => profiles.filter((profile) => profile.id === id))
    : [...profiles].sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier]);
  return preferred.filter((profile) =>
    ticket.requiredCapabilities.every((capability) => profile.capabilities.includes(capability)),
  );
}

