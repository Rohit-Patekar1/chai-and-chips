/**
 * Turns a saved hand (its history summary) into steps you can play back one by one.
 * Pure data: no DOM, so it is easy to check. Other players' cards appear only at the end,
 * and only if they were shown at the table.
 */
export type Card = string;

export interface ReplayPlayer {
  seat: number; name: string; you: boolean;
  startStack: number | null; stack: number | null; committed: number;
  folded: boolean; seen: boolean; allIn: boolean;
  cards: Card[] | null; action: string | null; won: boolean; net: number; handName: string | null;
}
export interface ReplayStep {
  label: string;
  board: Card[];
  pot: number;
  players: ReplayPlayer[];
  actorSeat: number | null;
  final: boolean;
}

const STREET_NAMES: Record<string, string> = { flop: 'The flop', turn: 'The turn', river: 'The river' };
const BOARD_AT: Record<string, number> = { preflop: 0, flop: 3, turn: 4, river: 5, done: 5 };

function words(e: any, isHoldem: boolean): string {
  const amt = e.amount ? ` ${e.amount.toLocaleString('en-IN')}` : '';
  switch (e.type) {
    case 'sb': case 'small-blind': case 'post-sb': return `posts the small blind${amt}`;
    case 'bb': case 'big-blind': case 'post-bb': return `posts the big blind${amt}`;
    case 'fold': return 'folds';
    case 'check': return 'checks';
    case 'call': return `calls${amt}`;
    case 'bet': return `bets${amt}`;
    case 'raise': return isHoldem ? `raises to ${Number(e.to ?? e.amount).toLocaleString('en-IN')}` : `raises, ${e.blind ? 'blind' : 'chaal'}${amt}`;
    case 'allin': return `goes all-in${amt}`;
    case 'chaal': return e.blind ? `plays blind${amt}` : `plays chaal${amt}`;
    case 'see': return 'looks at their cards';
    case 'pack': return 'packs';
    case 'show': return `asks for a show${amt}`;
    case 'sideshow': return `asks ${e.target ?? 'the previous player'} for a side show${amt}`;
    case 'sideshow-accept': return `accepts the side show. ${e.loser ?? 'The lower hand'} packs`;
    case 'sideshow-deny': return 'denies the side show';
    default: return e.type + amt;
  }
}

export function buildReplay(summary: any): ReplayStep[] {
  const isHoldem = summary.game === 'holdem';
  const fullBoard: Card[] = summary.board ?? [];
  const players: ReplayPlayer[] = (summary.players ?? []).slice().sort((a: any, b: any) => a.seat - b.seat).map((p: any) => ({
    seat: p.seat, name: p.you ? 'You' : String(p.name ?? 'Player').replace(' (bot)', ''), you: !!p.you,
    startStack: typeof p.startStack === 'number' ? p.startStack : null,
    stack: typeof p.startStack === 'number' ? p.startStack : null,
    committed: 0, folded: false, seen: false, allIn: false,
    cards: p.you ? p.cards ?? null : null, action: null, won: false, net: p.net ?? 0, handName: null,
  }));
  const bySeat = new Map(players.map((p) => [p.seat, p]));
  const byName = new Map(players.map((p) => [String(summary.players.find((x: any) => x.seat === p.seat)?.name), p]));
  const find = (e: any) => (typeof e.seat === 'number' ? bySeat.get(e.seat) : byName.get(e.name));
  const steps: ReplayStep[] = [];
  let board: Card[] = [];
  let street = 'preflop';
  const pot = () => players.reduce((s, p) => s + p.committed, 0);
  const snap = (label: string, actorSeat: number | null, final = false) => {
    steps.push({ label, board: board.slice(), pot: pot(), players: players.map((p) => ({ ...p, cards: p.cards ? p.cards.slice() : null })), actorSeat, final });
  };
  snap(isHoldem ? 'Two cards each' : 'Three cards each, face down', null);

  const log: any[] = (summary.log ?? []).filter((e: any) => e.type !== 'end');
  for (let i = 0; i < log.length; i++) {
    const e = log[i];
    // Teen Patti: everyone's boot is one step.
    if (!isHoldem && e.type === 'boot') {
      let j = i;
      while (j < log.length && log[j].type === 'boot') { const p = find(log[j]); if (p) { p.committed += log[j].amount ?? 0; if (p.stack !== null) p.stack -= log[j].amount ?? 0; } j++; }
      i = j - 1;
      snap(`Everyone puts in the boot${summary.boot ? ` of ${summary.boot}` : ''}`, null);
      continue;
    }
    if (isHoldem && e.street && e.street !== street && BOARD_AT[e.street] > BOARD_AT[street]) {
      street = e.street;
      board = fullBoard.slice(0, BOARD_AT[street]);
      for (const p of players) p.action = null;
      snap(STREET_NAMES[street] ?? 'Next cards', null);
    }
    const p = find(e);
    if (!p) continue;
    const amt = e.amount ?? 0;
    if (amt) { p.committed += amt; if (p.stack !== null) { p.stack -= amt; if (p.stack <= 0) p.allIn = isHoldem; } }
    if (e.type === 'fold' || e.type === 'pack') p.folded = true;
    if (e.type === 'see') p.seen = true;
    if (e.type === 'chaal' || e.type === 'raise' || e.type === 'show' || e.type === 'sideshow') { if (!isHoldem && e.blind === false) p.seen = true; }
    if (e.type === 'sideshow-accept') {
      const loser = typeof e.loserSeat === 'number' ? bySeat.get(e.loserSeat) : byName.get(e.loser);
      if (loser) { loser.folded = true; loser.action = 'packed'; }
    }
    p.action = e.type;
    snap(`${p.name} ${words(e, isHoldem)}`, p.seat);
  }
  if (isHoldem && board.length < fullBoard.length) {
    board = fullBoard.slice();
    snap('The rest of the board', null);
  }
  // The result: shown cards, winners, final stacks.
  for (const sp of summary.players ?? []) {
    const p = bySeat.get(sp.seat); if (!p) continue;
    if (sp.cards && (sp.revealed || sp.you)) p.cards = sp.cards;
    p.won = !!sp.won; p.handName = sp.handName ?? null; p.net = sp.net ?? 0;
    if (p.startStack !== null) p.stack = p.startStack + p.net;
    p.action = null;
  }
  const winners = players.filter((p) => p.won);
  const total = pot();
  const how = summary.reason === 'fold' ? 'everyone else folded' : summary.reason === 'potlimit' ? 'the pot limit was reached' : isHoldem ? 'the showdown' : 'the show';
  const label = winners.length
    ? `${winners.map((w) => w.name).join(' and ')} ${winners.length > 1 ? 'split' : (winners[0].you ? 'win' : 'wins')} ${total.toLocaleString('en-IN')} after ${how}${winners.length === 1 && winners[0].handName ? `, with ${winners[0].handName}` : ''}`
    : 'Hand over';
  snap(label, null, true);
  return steps;
}
