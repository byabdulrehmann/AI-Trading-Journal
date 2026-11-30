/**
 * An index for every foreign key that had none. Postgres doesn't add them itself, and without one, deleting an account
 * (or a tag, a strategy, a challenge) scans the whole referencing table for its rows, and per-user lists scan every
 * user's rows. Found by listing foreign keys no index starts with; the schema test keeps that list empty. Also the
 * dates the sign-in clean-up deletes by.
 */
export default String.raw`
-- Newest first per user is how the activity page reads it.
CREATE INDEX activity_log_user ON activity_log (user_id, id);
CREATE INDEX attachments_user ON attachments (user_id);
CREATE INDEX backtest_sessions_price_account ON backtest_sessions (price_account_id);
CREATE INDEX challenges_account ON challenges (account_id);
CREATE INDEX goals_account ON goals (account_id);
CREATE INDEX goals_user ON goals (user_id);
CREATE INDEX import_batches_account ON import_batches (account_id);
CREATE INDEX jarvis_conversations_user ON jarvis_conversations (user_id);
CREATE INDEX jarvis_memories_user ON jarvis_memories (user_id);
CREATE INDEX missed_trades_strategy ON missed_trades (strategy_id);
CREATE INDEX notes_folder ON notes (folder_id);
CREATE INDEX prop_expenses_challenge ON prop_expenses (challenge_id);
CREATE INDEX reconciliations_user ON reconciliations (user_id);
CREATE INDEX routine_checks_item ON routine_checks (item_id);
CREATE INDEX routine_items_user ON routine_items (user_id);
CREATE INDEX tag_rule_hits_trade ON tag_rule_hits (trade_id);
CREATE INDEX tag_rules_user ON tag_rules (user_id);
CREATE INDEX trade_tags_tag ON trade_tags (tag_id);
CREATE INDEX trades_strategy ON trades (strategy_id);

-- Every sign-in sweeps what has expired; by date, these find only those rows instead of reading every one.
CREATE INDEX sessions_expires ON sessions (expires_at);
CREATE INDEX known_browsers_seen ON known_browsers (last_seen_at);
CREATE INDEX email_tokens_expires ON email_tokens (expires_at);
`;
