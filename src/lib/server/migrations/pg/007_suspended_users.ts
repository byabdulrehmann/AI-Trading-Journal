/**
 * An administrator can suspend an account: it can't sign in, its sessions end, and its MetaTrader connector stops
 * being accepted. Nothing is deleted, so lifting the suspension gives the account back as it was.
 */
export default String.raw`
ALTER TABLE users ADD COLUMN suspended_at TEXT;
`;
