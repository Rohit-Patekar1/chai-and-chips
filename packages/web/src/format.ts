const nf = new Intl.NumberFormat('en-IN');
export const fmt = (n: number | null | undefined) => (n == null ? '–' : nf.format(Math.round(n)));
export const short = (n: number) => {
  if (n >= 1e7) return `${+(n / 1e7).toFixed(2)}Cr`;
  if (n >= 1e5) return `${+(n / 1e5).toFixed(2)}L`;
  if (n >= 1e4) return `${+(n / 1e3).toFixed(1)}K`;
  return nf.format(n);
};
export const AVATARS = ['🐯', '🦊', '🐼', '🦁', '🐨', '🐸', '🐙', '🦉', '🐵', '🐺', '🦄', '🐲'];
export const AVATAR_BG = ['#e76f51', '#f4a261', '#2a9d8f', '#e9c46a', '#8ab17d', '#5aa9e6', '#b56576', '#6d597a', '#c77dff', '#4d908e', '#f28482', '#43aa8b'];
export const ACTION_LABEL: Record<string, string> = {
  fold: 'Fold', check: 'Check', call: 'Call', bet: 'Bet', raise: 'Raise', allin: 'All-in', sb: 'Small blind', bb: 'Big blind',
  pack: 'Pack', chaal: 'Chaal', blind: 'Blind', 'blind-raise': 'Blind ×2', see: 'Seen', show: 'Show', sideshow: 'Side show', deny: 'Denied',
};
export const GAME_NAME = { holdem: "Texas Hold'em", teenpatti: 'Teen Patti' } as const;
