export interface Ballot {
    text: string;
    charConfidences: readonly number[];
    confidence: number;
}

export interface VoteResult {
    text: string;
    /** Weakest character, scaled by how many ballots agree. */
    confidence: number;
    /** Ballots that took part in the character vote. */
    voters: number;
}

/**
 * Character-wise majority vote. Ballots first agree on a length, then each
 * position takes the most frequent character; confidence breaks ties.
 */
export function voteCharacters(ballots: readonly Ballot[]): VoteResult | null {
    if (ballots.length === 0) return null;
    const byLength = new Map<number, Ballot[]>();
    for (const ballot of ballots) {
        const group = byLength.get(ballot.text.length);
        if (group) group.push(ballot);
        else byLength.set(ballot.text.length, [ballot]);
    }
    const voters = [...byLength.values()].reduce((best, group) =>
        group.length > best.length || (group.length === best.length && weight(group) > weight(best)) ? group : best,
    );

    let text = "";
    let weakest = 1;
    let agreement = 0;
    for (let i = 0; i < voters[0]!.text.length; i += 1) {
        const tally = new Map<string, { count: number; sum: number }>();
        for (const voter of voters) {
            const char = voter.text[i]!;
            const entry = tally.get(char) ?? { count: 0, sum: 0 };
            entry.count += 1;
            entry.sum += voter.charConfidences[i] ?? voter.confidence;
            tally.set(char, entry);
        }
        let winner = "";
        let won = { count: 0, sum: 0 };
        for (const [char, entry] of tally) {
            if (entry.count > won.count || (entry.count === won.count && entry.sum > won.sum)) {
                winner = char;
                won = entry;
            }
        }
        text += winner;
        weakest = Math.min(weakest, won.sum / won.count);
        agreement += won.count / ballots.length;
    }
    agreement /= Math.max(1, text.length);
    return {
        text,
        confidence: Math.max(0, Math.min(1, weakest * agreement)),
        voters: voters.length,
    };
}

/** Most frequent value; null when two values tie for the lead. */
export function majority<T>(values: readonly T[]): T | null {
    const tally = new Map<T, number>();
    let best: T | null = null;
    let bestCount = 0;
    for (const value of values) {
        const count = (tally.get(value) ?? 0) + 1;
        tally.set(value, count);
        if (count > bestCount) {
            best = value;
            bestCount = count;
        } else if (count === bestCount) best = null;
    }
    return best;
}

/** Edit distance between two plate texts. */
export function plateDistance(a: string, b: string): number {
    let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i += 1) {
        const current = [i];
        for (let j = 1; j <= b.length; j += 1) {
            current.push(
                Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)),
            );
        }
        previous = current;
    }
    return previous[b.length]!;
}

function weight(ballots: readonly Ballot[]): number {
    return ballots.reduce((sum, ballot) => sum + ballot.confidence, 0);
}
