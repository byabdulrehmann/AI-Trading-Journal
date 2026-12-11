//+------------------------------------------------------------------+
//| JournalSync.mq4                                                  |
//| Sends this MT4 account's closed trades, open trades and balance  |
//| to your trading journal, once a minute, and once a day the daily |
//| prices of the markets on the journal's Market page.              |
//|                                                                  |
//| Read-only: it never places, changes or closes a trade, and it    |
//| never sees or sends any password. It sends only to the address   |
//| you give it, with the connector token you made in the journal.   |
//|                                                                  |
//| Setup                                                            |
//|  1. In the journal, Accounts > Connect MetaTrader: make a token  |
//|     and copy it.                                                 |
//|  2. MT4: Tools > Options > Expert Advisors > tick "Allow         |
//|     WebRequest for listed URL" and add the journal's address.    |
//|  3. In the Terminal window's Account History tab, right-click    |
//|     and choose All History: MT4 only shows the connector the     |
//|     history loaded there.                                        |
//|  4. Put this file in MQL4\Experts (File > Open Data Folder),     |
//|     open it in MetaEditor and press Compile.                     |
//|  5. Drag JournalSync onto any one chart and paste the address    |
//|     and the token. Keep MT4 running for it to keep sending.      |
//|                                                                  |
//| The journal reads MetaTrader 5's format, so each closed MT4      |
//| order goes as the two deals MT5 would show for it: the opening   |
//| one and the closing one, joined by the order's ticket. An order  |
//| closed in parts shows as one trade per part: MT4 gives what's    |
//| left a new ticket each time.                                     |
//+------------------------------------------------------------------+
#property copyright "Your trading journal"
#property version   "1.10"
#property description "Sends closed trades, open trades and balance to your trading journal. Read-only."
#property strict

input string JournalAddress = "https://example.com"; // Journal address, as you open it in the browser
input string ConnectorToken = "";                     // Connector token from the journal (starts with mt5c_)

#define BATCH_ORDERS  250   // closed orders per request (two deals each); history goes in several
#define MAX_BATCHES   20    // per minute, so a long history arrives over a few minutes
#define TIMEOUT_MS    15000
#define HEDGING       2     // MT5's ACCOUNT_MARGIN_MODE_RETAIL_HEDGING: how MT4 accounts always work
#define BAR_YEARS     11    // daily history sent the first time; later days send only new bars
#define BARS_PER_SEND 3000  // per symbol and request, under the journal's limit of 4000

// The Market page's markets, as brokers commonly name them. Missing ones are skipped.
string g_markets[] = {"XAUUSD","GOLD","XAGUSD","SILVER","EURUSD","GBPUSD","USDJPY","USDCHF","USDCAD","AUDUSD","NZDUSD",
                      "EURGBP","EURJPY","GBPJPY","AUDJPY","US500","SPX500","US100","NAS100","USTEC","US30","DJ30","WS30",
                      "USOIL","WTI","XTIUSD","BTCUSD"};

string g_cursorName;        // close time of the last order sent, kept across restarts, per account and journal
string g_barsPrefix;        // per symbol: time of the last daily bar sent

//+------------------------------------------------------------------+
//| JSON helpers: plain text only                                    |
//+------------------------------------------------------------------+
string J(string s)
  {
   string out = "";
   for(int i = 0; i < StringLen(s); i++)
     {
      ushort c = StringGetCharacter(s, i);
      if(c == '"')       out += "\\\"";
      else if(c == '\\') out += "\\\\";
      else if(c < 32)    out += StringFormat("\\u%04x", c);
      else               out += ShortToString(c);
     }
   return "\"" + out + "\"";
  }

string N(double v)  { return DoubleToString(v, 8); }
string I(long v)    { return IntegerToString(v); }
string B(bool v)    { return v ? "true" : "false"; }

//+------------------------------------------------------------------+
//| Parts of the report                                              |
//+------------------------------------------------------------------+
string AccountJson()
  {
   return "{\"login\":" + I(AccountInfoInteger(ACCOUNT_LOGIN)) +
          ",\"currency\":" + J(AccountInfoString(ACCOUNT_CURRENCY)) +
          ",\"company\":" + J(AccountInfoString(ACCOUNT_COMPANY)) +
          ",\"balance\":" + N(AccountInfoDouble(ACCOUNT_BALANCE)) +
          ",\"equity\":" + N(AccountInfoDouble(ACCOUNT_EQUITY)) +
          ",\"margin\":" + N(AccountInfoDouble(ACCOUNT_MARGIN)) +
          ",\"margin_free\":" + N(AccountInfoDouble(ACCOUNT_MARGIN_FREE)) +
          ",\"margin_level\":" + N(AccountInfoDouble(ACCOUNT_MARGIN_LEVEL)) +
          ",\"profit\":" + N(AccountInfoDouble(ACCOUNT_PROFIT)) +
          ",\"leverage\":" + I(AccountInfoInteger(ACCOUNT_LEVERAGE)) +
          ",\"margin_mode\":" + I(HEDGING) +
          ",\"trade_allowed\":" + B(AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) != 0) + "}";
  }

// The selected open market order, as an MT5 position.
string PositionJson()
  {
   return "{\"identifier\":" + I(OrderTicket()) +
          ",\"symbol\":" + J(OrderSymbol()) +
          ",\"type\":" + I(OrderType()) +
          ",\"volume\":" + N(OrderLots()) +
          ",\"price_open\":" + N(OrderOpenPrice()) +
          ",\"price_current\":" + N(OrderClosePrice()) +   // for an open order, the current price
          ",\"sl\":" + N(OrderStopLoss()) +
          ",\"tp\":" + N(OrderTakeProfit()) +
          ",\"swap\":" + N(OrderSwap()) +
          ",\"profit\":" + N(OrderProfit()) +
          ",\"time\":" + I((long)OrderOpenTime()) +
          ",\"time_msc\":" + I((long)OrderOpenTime() * 1000) + "}";
  }

// One MT5-style deal for the selected order: entry 0 opens it, entry 1 closes it with the opposite side.
// Deal tickets are the order ticket times two, plus one for the close, so every deal keeps its own number.
string DealJson(bool closing)
  {
   int side = closing ? 1 - OrderType() : OrderType();
   datetime t = closing ? OrderCloseTime() : OrderOpenTime();
   return "{\"ticket\":" + I((long)OrderTicket() * 2 + (closing ? 1 : 0)) +
          ",\"order\":" + I(OrderTicket()) +
          ",\"time\":" + I((long)t) +
          ",\"time_msc\":" + I((long)t * 1000) +
          ",\"type\":" + I(side) +
          ",\"entry\":" + I(closing ? 1 : 0) +
          ",\"position_id\":" + I(OrderTicket()) +
          ",\"volume\":" + N(OrderLots()) +
          ",\"price\":" + N(closing ? OrderClosePrice() : OrderOpenPrice()) +
          ",\"commission\":" + N(closing ? 0 : OrderCommission()) +
          ",\"swap\":" + N(closing ? OrderSwap() : 0) +
          ",\"profit\":" + N(closing ? OrderProfit() : 0) +
          ",\"fee\":0" +
          ",\"symbol\":" + J(OrderSymbol()) +
          ",\"sl\":" + N(closing ? 0 : OrderStopLoss()) +
          ",\"tp\":" + N(closing ? 0 : OrderTakeProfit()) + "}";
  }

string SymbolJson(string name)
  {
   return J(name) + ":{\"name\":" + J(name) +
          ",\"trade_contract_size\":" + N(SymbolInfoDouble(name, SYMBOL_TRADE_CONTRACT_SIZE)) +
          ",\"digits\":" + I(SymbolInfoInteger(name, SYMBOL_DIGITS)) +
          ",\"point\":" + N(SymbolInfoDouble(name, SYMBOL_POINT)) +
          ",\"trade_tick_size\":" + N(SymbolInfoDouble(name, SYMBOL_TRADE_TICK_SIZE)) +
          ",\"trade_tick_value\":" + N(SymbolInfoDouble(name, SYMBOL_TRADE_TICK_VALUE)) +
          ",\"currency_base\":" + J(SymbolInfoString(name, SYMBOL_CURRENCY_BASE)) +
          ",\"currency_profit\":" + J(SymbolInfoString(name, SYMBOL_CURRENCY_PROFIT)) + "}";
  }

void AddSymbol(string s, string &seen, string &symbols)
  {
   if(StringFind(seen, ";" + s + ";") >= 0) return;
   seen += s + ";";
   if(symbols != "") symbols += ",";
   symbols += SymbolJson(s);
  }

//+------------------------------------------------------------------+
//| One request; true when the journal accepted it                   |
//+------------------------------------------------------------------+
bool Post(string body)
  {
   string url = JournalAddress;
   if(StringSubstr(url, StringLen(url) - 1) == "/") url = StringSubstr(url, 0, StringLen(url) - 1);
   url += "/api/ingest/mt5";
   string headers = "Content-Type: application/json\r\nAuthorization: Bearer " + ConnectorToken + "\r\n";
   char data[], result[];
   string resultHeaders;
   int len = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8);
   ArrayResize(data, len - 1); // without the closing zero
   ResetLastError();
   int status = WebRequest("POST", url, headers, TIMEOUT_MS, data, result, resultHeaders);
   if(status == -1)
     {
      int err = GetLastError();
      if(err == 4060 || err == 4014) Show("Allow the journal's address: Tools > Options > Expert Advisors > Allow WebRequest for listed URL, then add " + JournalAddress);
      else Show("Couldn't reach the journal (error " + IntegerToString(err) + "). It will try again in a minute.");
      return false;
     }
   if(status == 401) { Show("The journal refused the connector token. Make a new one under Accounts and paste it here."); return false; }
   if(status != 200) { Show("The journal answered " + IntegerToString(status) + ": " + CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8)); return false; }
   Show("Connected. Last report " + TimeToString(TimeLocal(), TIME_DATE | TIME_SECONDS) + ".");
   return true;
  }

void Show(string text) { Comment("JournalSync: ", text); Print("JournalSync: ", text); }

//+------------------------------------------------------------------+
//| A report: account and open trades, plus the next batch of closed |
//| orders after the cursor, oldest first. Returns how many orders   |
//| it carried, or -1 if the journal didn't accept it.               |
//+------------------------------------------------------------------+
int Report()
  {
   datetime cursor = (datetime)(GlobalVariableCheck(g_cursorName) ? GlobalVariableGet(g_cursorName) : 0);

   // MT4 doesn't promise history in time order: collect what's new by close time, then sort.
   double pending[][2];
   int found = 0;
   int total = OrdersHistoryTotal();
   ArrayResize(pending, total);
   for(int i = 0; i < total; i++)
     {
      if(!OrderSelect(i, SELECT_BY_POS, MODE_HISTORY)) continue;
      if(OrderType() != OP_BUY && OrderType() != OP_SELL) continue;   // balance, credit, cancelled pending orders
      if(OrderCloseTime() <= cursor) continue;                         // sent before
      pending[found][0] = (double)OrderCloseTime();
      pending[found][1] = (double)i;
      found++;
     }
   ArrayResize(pending, found);
   if(found > 1) ArraySort(pending);

   string deals = "", symbols = "", seen = ";";
   int count = 0;
   datetime last = cursor;
   for(int k = 0; k < found; k++)
     {
      datetime t = (datetime)pending[k][0];
      // A full batch stops at a new second, so orders closed at the same time always travel together.
      if(count >= BATCH_ORDERS && t != last) break;
      if(!OrderSelect((int)pending[k][1], SELECT_BY_POS, MODE_HISTORY)) continue;
      if(deals != "") deals += ",";
      deals += DealJson(false) + "," + DealJson(true);
      AddSymbol(OrderSymbol(), seen, symbols);
      count++;
      last = t;
     }

   string positions = "";
   for(int p = 0; p < OrdersTotal(); p++)
     {
      if(!OrderSelect(p, SELECT_BY_POS, MODE_TRADES)) continue;
      if(OrderType() != OP_BUY && OrderType() != OP_SELL) continue;   // pending orders aren't positions
      if(positions != "") positions += ",";
      positions += PositionJson();
      AddSymbol(OrderSymbol(), seen, symbols);                         // so its contract size is known
     }

   string body = "{\"server\":" + J(AccountInfoString(ACCOUNT_SERVER)) +
                 ",\"payload\":{\"account\":" + AccountJson() +
                 ",\"positions\":[" + positions + "]" +
                 ",\"orders\":[]" +
                 ",\"deals\":[" + deals + "]" +
                 ",\"history_orders\":[]" +
                 ",\"symbols\":{" + symbols + "}" +
                 ",\"quote_time\":" + I((long)TimeCurrent()) +
                 ",\"utc_now\":" + I((long)TimeGMT()) + "}}";
   if(!Post(body)) return -1;
   if(last > cursor) GlobalVariableSet(g_cursorName, (double)last);
   return count;
  }

//+------------------------------------------------------------------+
//| Daily prices: the broker's own name for a market, with its        |
//| suffix ("EURUSD.m"), or "" if the broker doesn't have it.         |
//+------------------------------------------------------------------+
string BrokerName(string market)
  {
   if(SymbolSelect(market, true)) return market;   // MT4: true only for a symbol this broker has
   for(int i = 0; i < SymbolsTotal(false); i++)
     {
      string s = SymbolName(i, false);
      if(StringFind(s, market) == 0 && StringLen(s) <= StringLen(market) + 4) return s;
     }
   return "";
  }

// One market's new daily bars, finished days only. Returns false only if the journal refused them.
bool SendBars(string market)
  {
   string name = BrokerName(market);
   if(name == "") return true;
   string key = g_barsPrefix + name;
   datetime since = (datetime)(GlobalVariableCheck(key) ? GlobalVariableGet(key) + 1 : TimeCurrent() - BAR_YEARS * 365 * 86400);
   SymbolSelect(name, true);
   MqlRates r[];
   ArraySetAsSeries(r, false);
   int n = CopyRates(name, PERIOD_D1, since, TimeCurrent(), r);
   if(n <= 1) return true;                       // nothing new; the last bar is today's, still open
   n--;
   for(int from = 0; from < n; from += BARS_PER_SEND)
     {
      int to = MathMin(n, from + BARS_PER_SEND);
      string rates = "";
      for(int i = from; i < to; i++)
        {
         if(rates != "") rates += ",";
         rates += "[" + I((long)r[i].time) + "," + N(r[i].open) + "," + N(r[i].high) + "," + N(r[i].low) + "," + N(r[i].close) + "]";
        }
      string body = "{\"server\":" + J(AccountInfoString(ACCOUNT_SERVER)) +
                    ",\"payload\":{\"account\":" + AccountJson() +
                    ",\"positions\":[],\"orders\":[],\"deals\":[],\"history_orders\":[],\"symbols\":{}" +
                    ",\"quote_time\":" + I((long)TimeCurrent()) +
                    ",\"utc_now\":" + I((long)TimeGMT()) +
                    ",\"bars\":[{\"symbol\":" + J(name) + ",\"rates\":[" + rates + "]}]}}";
      if(!Post(body)) return false;
      GlobalVariableSet(key, (double)r[to - 1].time);
     }
   return true;
  }

// All markets, once a day.
void SendAllBars()
  {
   string dayKey = g_barsPrefix + "day";
   double today = (double)(TimeCurrent() / 86400);
   if(GlobalVariableCheck(dayKey) && GlobalVariableGet(dayKey) == today) return;
   string done = ";";
   for(int i = 0; i < ArraySize(g_markets); i++)
     {
      string name = BrokerName(g_markets[i]);
      if(name == "" || StringFind(done, ";" + name + ";") >= 0) continue;
      done += name + ";";
      if(!SendBars(g_markets[i])) return;        // try again next minute
     }
   GlobalVariableSet(dayKey, today);
  }

//+------------------------------------------------------------------+
int OnInit()
  {
   if(StringFind(ConnectorToken, "mt5c_") != 0) { Show("Paste the connector token from the journal into the inputs."); return INIT_PARAMETERS_INCORRECT; }
   if(StringFind(JournalAddress, "https://") != 0 && StringFind(JournalAddress, "http://localhost") != 0) { Show("The journal address must start with https://"); return INIT_PARAMETERS_INCORRECT; }
   // Per account and journal: a second account or journal starts from the beginning of its own history.
   g_cursorName = "JournalSync4." + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "." + IntegerToString(StringLen(JournalAddress)) + "." + StringSubstr(ConnectorToken, StringLen(ConnectorToken) - 6);
   g_barsPrefix = g_cursorName + ".bars.";
   EventSetTimer(60);
   OnTimer();
   return INIT_SUCCEEDED;
  }

void OnDeinit(const int reason) { EventKillTimer(); Comment(""); }

void OnTimer()
  {
   // History in batches; once it's all sent, each minute is one report of the account and what's open.
   for(int i = 0; i < MAX_BATCHES; i++)
     {
      int sent = Report();
      if(sent < 0) return;
      if(sent < BATCH_ORDERS) break;
     }
   SendAllBars();
  }
//+------------------------------------------------------------------+
