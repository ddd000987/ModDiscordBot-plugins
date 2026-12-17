export const MAX_CHANNELS_PER_CATEGORY = 50;
export const DEFAULT_CATEGORY_BASE_NAME = 'Tickets';

/**
 * Format a ticket counter number with at least 4 digits (e.g. 1 -> "0001", 10000 -> "10000").
 */
export function formatTicketNumber(num: number): string {
  const safe = Math.max(1, Math.floor(num));
  return String(safe).padStart(4, '0');
}

export function openTicketName(num: number): string {
  return `ticket-${formatTicketNumber(num)}`;
}

export function closedTicketName(num: number): string {
  return `closed-${formatTicketNumber(num)}`;
}

export function transcriptFilename(num: number): string {
  return `transcript-${openTicketName(num)}.html`;
}

export interface CategoryCandidate {
  id: string;
  name: string;
  childCount: number;
}

export type CategoryChoice =
  | { kind: 'existing'; id: string; name: string; saveAsDefault: boolean }
  | { kind: 'create'; name: string; saveAsDefault: boolean };

/**
 * Choose which category to place a new channel-mode ticket in.
 *
 * - If `preferredId` exists and has fewer than 50 children, use it.
 * - Otherwise, if `preferredId` exists and is full, look for overflow categories
 *   named `<baseName> 2`, `<baseName> 3`, ... (where `baseName` is the full category's
 *   name stripped of a trailing ` <n>` suffix, or `"Tickets"` if no preferred category exists).
 * - If no `preferredId` is configured or it was deleted, look for `"Tickets"` first,
 *   then `"Tickets 2"`, `"Tickets 3"`, ... and signal `saveAsDefault: true` when creating
 *   or reusing the primary `"Tickets"` category.
 */
export function chooseCategory(
  categories: readonly CategoryCandidate[],
  preferredId: string | null,
  defaultBaseName: string = DEFAULT_CATEGORY_BASE_NAME,
): CategoryChoice {
  const byId = new Map<string, CategoryCandidate>();
  for (const cat of categories) {
    byId.set(cat.id, cat);
  }

  const preferred = preferredId ? byId.get(preferredId) : undefined;
  if (preferred && preferred.childCount < MAX_CHANNELS_PER_CATEGORY) {
    return {
      kind: 'existing',
      id: preferred.id,
      name: preferred.name,
      saveAsDefault: false,
    };
  }

  const preferredMissing = !preferred;
  const baseName = preferred
    ? stripOverflowSuffix(preferred.name)
    : defaultBaseName;

  const startIndex = preferredMissing ? 1 : 2;
  for (let idx = startIndex; idx <= 100; idx++) {
    const targetName = idx === 1 ? baseName : `${baseName} ${idx}`;
    const existing = categories.find(
      (c) => c.name.toLowerCase() === targetName.toLowerCase(),
    );
    if (!existing) {
      return {
        kind: 'create',
        name: targetName,
        saveAsDefault: preferredMissing && idx === 1,
      };
    }
    if (existing.childCount < MAX_CHANNELS_PER_CATEGORY) {
      return {
        kind: 'existing',
        id: existing.id,
        name: existing.name,
        saveAsDefault: preferredMissing && idx === 1,
      };
    }
  }

  return {
    kind: 'create',
    name: `${baseName} ${Date.now()}`,
    saveAsDefault: false,
  };
}

function stripOverflowSuffix(name: string): string {
  return name.replace(/\s+\d+$/, '').trim() || DEFAULT_CATEGORY_BASE_NAME;
}
