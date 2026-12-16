# Adding trades

## Three ways in
Log a trade by hand, import a CSV from your platform, or link MetaTrader under Accounts & MT5. Trades logged by hand or by file import show "Filled in by hand or by file import" on their account.

## Connecting MetaTrader 4 or 5
Open Accounts & MT5 and make a connector token. Copy it straight away: it's shown once. One token works for MT4 and MT5.
In MetaTrader, open Tools > Options > Expert Advisors, tick "Allow WebRequest for listed URL" and add the address the Accounts page shows. Then attach the JournalSync connector to a chart and keep MetaTrader running.
MT4 only: in the Account History tab, right-click and choose All History, so the connector can see your whole history.
The connector only reads your account. It never places, changes or closes trades.

## When synced figures look out of date
Open positions and balances come from the connector's last report and may be out of date. Check that MetaTrader is running with JournalSync on a chart. An account with no report yet keeps the trades already in your journal, and the connector picks up from where it is set up.

## Fees on new trades
The fee amounts under Settings → Trading defaults start every new trade you log by hand, and you can still change them on the trade. Imported and synced trades keep their own fees.
