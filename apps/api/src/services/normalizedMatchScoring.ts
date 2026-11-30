import { timeRanges, type MusicKind, type MusicProfile, type TimeRange } from './matchScoring.js';

const windowWeight = { short_term: 0.5, medium_term: 0.3, long_term: 0.2 };
const kindWeight = { artists: 0.6, tracks: 0.4 };
export const minimumRarityCohort = 20;
const maximumRarityWeight = 2;
export type ProfileEntry = { userId: string; profile: MusicProfile };
type Feature = {
  key: string; kind: MusicKind; spotifyId: string; name: string; imageUrl: string | null;
  weight: number; windows: { timeRange: TimeRange; rank: number }[];
};
export type PreparedMusicProfile = {
  features: ReadonlyMap<string, Feature>; channels: number; ignoredRows: number;
  counts: Record<MusicKind, number>;
};
export type RarityModel = {
  profileCount: number; enabled: boolean; documentFrequency: ReadonlyMap<string, number>;
};

export function prepareMusicProfile(profile: MusicProfile): PreparedMusicProfile {
  const features = new Map<string, Feature>();
  const channels = new Set<string>();
  const counts = { artists: 0, tracks: 0 };
  let ignoredRows = 0;
  for (const kind of ['artists', 'tracks'] as const) {
    const best = new Map<string, MusicProfile[MusicKind][number]>();
    for (const item of profile[kind]) {
      if (!item.spotifyId?.trim() || !timeRanges.includes(item.timeRange) ||
          !Number.isInteger(item.rank) || item.rank < 1 || item.rank > 50) {
        ignoredRows++;
        continue;
      }
      const key = JSON.stringify([item.timeRange, item.spotifyId]);
      const previous = best.get(key);
      if (!previous || item.rank < previous.rank ||
          (item.rank === previous.rank && item.name < previous.name)) best.set(key, item);
    }
    const ordered = [...best.values()].sort((a, b) => timeRanges.indexOf(a.timeRange) - timeRanges.indexOf(b.timeRange) || a.spotifyId.localeCompare(b.spotifyId));
    for (const item of ordered) {
      channels.add(`${kind}:${item.timeRange}`);
      const key = `${kind}:${item.spotifyId}`;
      const mass = kindWeight[kind] * windowWeight[item.timeRange] / Math.log2(item.rank + 1);
      const previous = features.get(key);
      features.set(key, {
        key, kind, spotifyId: item.spotifyId,
        name: previous && previous.name < item.name ? previous.name : item.name,
        imageUrl: previous?.imageUrl ?? item.imageUrl,
        weight: (previous?.weight ?? 0) + mass,
        windows: [...(previous?.windows ?? []), { timeRange: item.timeRange, rank: item.rank }]
      });
    }
    counts[kind] = [...features.values()].filter(item => item.kind === kind).length;
  }
  return { features, channels: channels.size, ignoredRows, counts };
}

export function prepareMatchingCohort(entries: readonly ProfileEntry[]) {
  const profiles = new Map<string, PreparedMusicProfile>();
  const documentFrequency = new Map<string, number>();
  let profileCount = 0;
  for (const entry of entries) {
    if (!entry.userId || profiles.has(entry.userId)) throw new Error('Corpus requires unique nonempty user IDs.');
    const prepared = prepareMusicProfile(entry.profile);
    profiles.set(entry.userId, prepared);
    if (!prepared.features.size) continue;
    profileCount++;
    for (const key of prepared.features.keys()) documentFrequency.set(key, (documentFrequency.get(key) ?? 0) + 1);
  }
  return { profiles, model: { profileCount, enabled: profileCount >= minimumRarityCohort, documentFrequency } satisfies RarityModel };
}

export function buildRarityModel(entries: readonly ProfileEntry[]): RarityModel {
  return prepareMatchingCohort(entries).model;
}

function rarityWeight(key: string, model: RarityModel) {
  const frequency = model.documentFrequency.get(key);
  if (!model.enabled || !frequency) return 1;
  return Math.min(maximumRarityWeight, 1 + Math.log((model.profileCount + 1) / (frequency + 1)));
}

export function comparePreparedProfiles(a: PreparedMusicProfile, b: PreparedMusicProfile, model: RarityModel) {
  const keys = [...new Set([...a.features.keys(), ...b.features.keys()])].sort();
  const shared: (Feature & {
    sharedWeight: number; contribution: number;
    yourWindows: Feature['windows']; theirWindows: Feature['windows'];
  })[] = [];
  let intersection = 0;
  let union = 0;
  for (const key of keys) {
    const left = a.features.get(key);
    const right = b.features.get(key);
    const idf = rarityWeight(key, model);
    const leftMass = (left?.weight ?? 0) * idf;
    const rightMass = (right?.weight ?? 0) * idf;
    const sharedWeight = Math.min(leftMass, rightMass);
    intersection += sharedWeight;
    union += Math.max(leftMass, rightMass);
    if (left && right) shared.push({ ...left, sharedWeight, contribution: 0, yourWindows: left.windows, theirWindows: right.windows });
  }
  const sufficient = a.features.size > 0 && b.features.size > 0;
  const similarity = sufficient && union ? Math.min(1, Math.max(0, intersection / union)) : null;
  for (const item of shared) item.contribution = union ? item.sharedWeight / union : 0;
  shared.sort((x, y) => y.contribution - x.contribution || x.key.localeCompare(y.key));
  return {
    version: 'rank-rarity-jaccard-v1' as const,
    score: similarity === null ? null : 100 * similarity,
    similarity,
    evidence: sufficient ? (Math.min(a.features.size, b.features.size) < 10 || shared.length < 3 ||
      Math.min(a.channels, b.channels) < 6 ? 'limited' as const : 'available' as const) : 'insufficient' as const,
    intersection, union, shared,
    profileItems: [a.features.size, b.features.size],
    observedChannels: [a.channels, b.channels],
    ignoredRows: [a.ignoredRows, b.ignoredRows],
    rarityEnabled: model.enabled,
    corpusProfiles: model.profileCount
  };
}

export function compareNormalizedProfiles(yours: MusicProfile, theirs: MusicProfile, model: RarityModel) {
  return comparePreparedProfiles(prepareMusicProfile(yours), prepareMusicProfile(theirs), model);
}

export function explainPreparedComparison(a: PreparedMusicProfile, b: PreparedMusicProfile, model: RarityModel) {
  const comparison = comparePreparedProfiles(a, b, model);
  const sharedItems = comparison.shared.map(item => ({
    kind: item.kind, spotifyId: item.spotifyId, name: item.name, imageUrl: item.imageUrl,
    contribution: item.contribution,
    yourWindows: item.yourWindows, theirWindows: item.theirWindows,
    windows: item.yourWindows.flatMap(yourWindow => {
      const theirWindow = item.theirWindows.find(window => window.timeRange === yourWindow.timeRange);
      return theirWindow ? [{ timeRange: yourWindow.timeRange, yourRank: yourWindow.rank, theirRank: theirWindow.rank }] : [];
    })
  }));
  return {
    score: comparison.score,
    explanation: {
      version: comparison.version,
      status: comparison.score === null ? 'insufficient_data' as const : 'ready' as const,
      limitedData: comparison.evidence !== 'available',
      evidence: comparison.evidence,
      rarityWeighted: model.enabled,
      counts: { yourArtists: a.counts.artists, theirArtists: b.counts.artists, yourTracks: a.counts.tracks, theirTracks: b.counts.tracks },
      metrics: { intersectionWeight: comparison.intersection, unionWeight: comparison.union },
      sharedArtists: sharedItems.filter(item => item.kind === 'artists'),
      sharedTracks: sharedItems.filter(item => item.kind === 'tracks')
    }
  };
}

export function rankExperimentalMatches(viewerId: string, entries: readonly ProfileEntry[], blockedIds: ReadonlySet<string> = new Set()) {
  const eligible = entries.filter(entry => entry.userId === viewerId || !blockedIds.has(entry.userId));
  const { model, profiles } = prepareMatchingCohort(eligible);
  const viewer = profiles.get(viewerId);
  if (!viewer) return [];
  return eligible.filter(entry => entry.userId !== viewerId).map(entry => ({
    userId: entry.userId, ...comparePreparedProfiles(viewer, profiles.get(entry.userId)!, model)
  })).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.userId.localeCompare(b.userId));
}
