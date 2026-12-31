export type BookingOffer = {
  ticket: string; start: string; end: string; adults: number;
  rooms: {room: string; type: string}[]; name: string; guest: string;
  breakfast: boolean | null; total?: string;
};
export type BookingChoice = {
  ticket: string; room: string; name: string; board: 'BB' | 'RO';
  start: string; end: string; adults: number; guest: string;
};
