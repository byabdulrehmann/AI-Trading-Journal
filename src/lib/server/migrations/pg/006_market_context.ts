/**
 * The Market page's own data per user: daily bars from the user's broker, sent by their MetaTrader connector. They
 * are that broker's prices, licensed to that user, so they are never shared between users, and they go with the user.
 */
export default String.raw`
CREATE TABLE user_price_bars (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  time BIGINT NOT NULL,
  open DOUBLE PRECISION NOT NULL,
  high DOUBLE PRECISION NOT NULL,
  low DOUBLE PRECISION NOT NULL,
  close DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (user_id, symbol, time)
);
`;
