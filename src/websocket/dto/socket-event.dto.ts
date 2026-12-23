export enum SocketEvent {
  TRADE_UPDATED = 'trade:updated',
  SIGNAL_PERFORMANCE = 'signal:performance',
  PORTFOLIO_CHANGED = 'portfolio:changed',
  NEW_SIGNAL = 'signal:new',
  CONTEST_LEADERBOARD_UPDATED = 'contest:leaderboard:updated',
  MATCH_UNMATCHED = 'match:unmatched',
  NOTIFICATION = 'notification:new',
  CHAT_MESSAGE = 'chat:message',
  CHAT_READ = 'chat:read',
  CHAT_MESSAGE_DELETED = 'chat:message:deleted',
  TYPING_START = 'typing:start',
  TYPING_STOP = 'typing:stop',
}

export enum SocketRoom {
  SIGNALS_FEED = 'signals:feed',
  LEADERBOARD_TOP100 = 'leaderboard:top100',
}

export function contestLeaderboardRoom(contestId: string): string {
  return `contest:leaderboard:${contestId}`;
}

export interface RoomSubscriptionDto {
  room: SocketRoom;
}

export interface SocketEventPayload<T = unknown> {
  event: SocketEvent;
  data: T;
}
