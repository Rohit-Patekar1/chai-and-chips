export type { TableView, SeatView, ChatMessage } from '../../server/src/game/table';
export interface User { id: string; username: string; avatar: number }
export interface LobbyTable {
  variant?: string | null;
  id: string; name: string; game: 'holdem' | 'teenpatti'; isPrivate: boolean; stakes: string;
  minBuyIn: number; maxBuyIn: number; players: number; humans: number; maxSeats: number;
}
