//+------------------------------------------------------------------+
//| JournalSync.mq5                                                  |
//| Sends this MT5 account's closed deals, open positions and        |
//| balance to your trading journal, once a minute, and once a day   |
//| the daily prices of the markets on the journal's Market page.    |
//|                                                                  |
//| Read-only: it never places, changes or closes a trade, and it    |
//| never sees or sends any password. It sends only to the address   |
//| you give it, with the connector token you made in the journal.   |
//|                                                                  |
//| Setup                                                            |
//|  1. In the journal, Accounts > Connect MetaTrader 5: make a      |
//|     token and copy it.                                           |
//|  2. MT5: Tools > Options > Expert Advisors > tick "Allow         |
//|     WebRequest for listed URL" and add the journal's address.    |
//|  3. Put this file in MQL5\Experts (File > Open Data Folder),     |
//|     open it in MetaEditor and press Compile.                     |
//|  4. Drag JournalSync onto any one chart and paste the address    |
//|     and the token. Algo Trading doesn't need to be on: it never  |
//|     trades. Keep MT5 running for it to keep sending.             |
//+------------------------------------------------------------------+
#property copyright "Your trading journal"
#property version   "1.10"
#property description "Sends closed deals, open positions and balance to your trading journal. Read-only."

input string JournalAddress = "https://example.com"; // Journal address, as you open it in the browser
input string ConnectorToken = "";                     // Connector token from the journal (starts with mt5c_)

#define BATCH_DEALS   500   // deals per request; history goes in several
#define MAX_BATCHES   20    // per minute, so a long history arrives over a few minutes
#define TIMEOUT_MS    15000
#define BAR_YEARS     11    // daily history sent the first time; later days send only new bars
#define BARS_PER_SEND 3000  // per symbol and request, under the journal's limit of 4000

// The Market page's markets, as brokers commonly name them. Missing ones are skipped.
string g_markets[] = {"XAUUSD","GOLD","XAGUSD","SILVER","EURUSD","GBPUSD","USDJPY","USDCHF","USDCAD","AUDUSD","NZDUSD",
                      "EURGBP","EURJPY","GBPJPY","AUDJPY","US500","SPX500","US100","NAS100","USTEC","US30","DJ30","WS30",
                      "USOIL","WTI","XTIUSD","BTCUSD"};

string g_cursorName;        // last sent deal time, kept across restarts, per account and journal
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
          ",\"margin_mode\":" + I(AccountInfoInteger(ACCOUNT_MARGIN_MODE)) +
          ",\"trade_allowed\":" + B(AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) != 0) + "}";
  }

string PositionsJson()
  {
   string out = "";
   for(int i = 0; i < PositionsTotal(); i++)
     {
      if(PositionGetTicket(i) == 0) continue;
      if(out != "") out += ",";
      out += "{\"identifier\":" + I(PositionGetInteger(POSITION_IDENTIFIER)) +
             ",\"symbol\":" + J(PositionGetString(POSITION_SYMBOL)) +
             ",\"type\":" + I(PositionGetInteger(POSITION_TYPE)) +
             ",\"volume\":" + N(PositionGetDouble(POSITION_VOLUME)) +
             ",\"price_open\":" + N(PositionGetDouble(POSITION_PRICE_OPEN)) +
             ",\"price_current\":" + N(PositionGetDouble(POSITION_PRICE_CURRENT)) +
             ",\"sl\":" + N(PositionGetDouble(POSITION_SL)) +
             ",\"tp\":" + N(PositionGetDouble(POSITION_TP)) +
             ",\"swap\":" + N(PositionGetDouble(POSITION_SWAP)) +
             ",\"profit\":" + N(PositionGetDouble(POSITION_PROFIT)) +
             ",\"time\":" + I(PositionGetInteger(POSITION_TIME)) +
             ",\"time_msc\":" + I(PositionGetInteger(POSITION_TIME_MSC)) + "}";
     }
   return "[" + out + "]";
  }

string OrderJson(ulong ticket)
  {
   return "{\"ticket\":" + I((long)ticket) +
          ",\"position_id\":" + I(HistoryOrderGetInteger(ticket, ORDER_POSITION_ID)) +
          ",\"sl\":" + N(HistoryOrderGetDouble(ticket, ORDER_SL)) +
          ",\"tp\":" + N(HistoryOrderGetDouble(ticket, ORDER_TP)) +
          ",\"symbol\":" + J(HistoryOrderGetString(ticket, ORDER_SYMBOL)) +
          ",\"type\":" + I(HistoryOrderGetInteger(ticket, ORDER_TYPE)) +
          ",\"state\":" + I(HistoryOrderGetInteger(ticket, ORDER_STATE)) +
          ",\"volume_initial\":" + N(HistoryOrderGetDouble(ticket, ORDER_VOLUME_INITIAL)) +
          ",\"volume_current\":" + N(HistoryOrderGetDouble(ticket, ORDER_VOLUME_CURRENT)) +
          ",\"price_open\":" + N(HistoryOrderGetDouble(ticket, ORDER_PRICE_OPEN)) +
          ",\"time_setup\":" + I(HistoryOrderGetInteger(ticket, ORDER_TIME_SETUP)) +
          ",\"time_done\":" + I(HistoryOrderGetInteger(ticket, ORDER_TIME_DONE)) + "}";
  }

string OpenOrdersJson()
  {
   string out = "";
   for(int i = 0; i < OrdersTotal(); i++)
     {
      ulong t = OrderGetTicket(i);
      if(t == 0) continue;
      if(out != "") out += ",";
      out += "{\"ticket\":" + I((long)t) +
             ",\"position_id\":" + I(OrderGetInteger(ORDER_POSITION_ID)) +
             ",\"sl\":" + N(OrderGetDouble(ORDER_SL)) +
             ",\"tp\":" + N(OrderGetDouble(ORDER_TP)) +
             ",\"symbol\":" + J(OrderGetString(ORDER_SYMBOL)) +
             ",\"type\":" + I(OrderGetInteger(ORDER_TYPE)) +
             ",\"state\":" + I(OrderGetInteger(ORDER_STATE)) +
             ",\"volume_initial\":" + N(OrderGetDouble(ORDER_VOLUME_INITIAL)) +
             ",\"volume_current\":" + N(OrderGetDouble(ORDER_VOLUME_CURRENT)) +
             ",\"price_open\":" + N(OrderGetDouble(ORDER_PRICE_OPEN)) +
             ",\"time_setup\":" + I(OrderGetInteger(ORDER_TIME_SETUP)) +
             ",\"time_done\":" + I(OrderGetInteger(ORDER_TIME_DONE)) + "}";
     }
   return "[" + out + "]";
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
      if(err == 4014) Show("Allow the journal's address: Tools > Options > Expert Advisors > Allow WebRequest for listed URL, then add " + JournalAddress);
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
//| A report: account and what's open, plus the next batch of        |
//| history after the cursor. Returns how many deals it carried, or  |
//| -1 if the journal didn't accept it.                              |
//+------------------------------------------------------------------+
int Report()
  {
   datetime cursor = (datetime)(GlobalVariableCheck(g_cursorName) ? GlobalVariableGet(g_cursorName) : 0);
   if(!HistorySelect(cursor, TimeCurrent() + 86400)) return -1;

   string deals = "", orders = "", symbols = "";
   string seenSymbols = ";";
   int count = 0;
   datetime last = cursor;
   int total = HistoryDealsTotal();
   for(int i = 0; i < total; i++)
     {
      ulong d = HistoryDealGetTicket(i);
      if(d == 0) continue;
      datetime t = (datetime)HistoryDealGetInteger(d, DEAL_TIME);
      if(t <= cursor) continue;                       // sent before
      // A full batch stops at a new second, so deals sharing a time always travel together.
      if(count >= BATCH_DEALS && t != last) break;
      string symbol = HistoryDealGetString(d, DEAL_SYMBOL);
      if(symbol == "") { last = t; continue; }        // balance and credit operations
      ulong order = (ulong)HistoryDealGetInteger(d, DEAL_ORDER);
      if(deals != "") deals += ",";
      deals += "{\"ticket\":" + I((long)d) +
               ",\"order\":" + I((long)order) +
               ",\"time\":" + I((long)t) +
               ",\"time_msc\":" + I(HistoryDealGetInteger(d, DEAL_TIME_MSC)) +
               ",\"type\":" + I(HistoryDealGetInteger(d, DEAL_TYPE)) +
               ",\"entry\":" + I(HistoryDealGetInteger(d, DEAL_ENTRY)) +
               ",\"position_id\":" + I(HistoryDealGetInteger(d, DEAL_POSITION_ID)) +
               ",\"volume\":" + N(HistoryDealGetDouble(d, DEAL_VOLUME)) +
               ",\"price\":" + N(HistoryDealGetDouble(d, DEAL_PRICE)) +
               ",\"commission\":" + N(HistoryDealGetDouble(d, DEAL_COMMISSION)) +
               ",\"swap\":" + N(HistoryDealGetDouble(d, DEAL_SWAP)) +
               ",\"profit\":" + N(HistoryDealGetDouble(d, DEAL_PROFIT)) +
               ",\"fee\":" + N(HistoryDealGetDouble(d, DEAL_FEE)) +
               ",\"symbol\":" + J(symbol) +
               ",\"sl\":" + N(HistoryDealGetDouble(d, DEAL_SL)) +
               ",\"tp\":" + N(HistoryDealGetDouble(d, DEAL_TP)) + "}";
      if(order > 0 && HistoryOrderSelect(order))
        {
         if(orders != "") orders += ",";
         orders += OrderJson(order);
        }
      if(StringFind(seenSymbols, ";" + symbol + ";") < 0)
        {
         seenSymbols += symbol + ";";
         if(symbols != "") symbols += ",";
         symbols += SymbolJson(symbol);
        }
      count++;
      last = t;
     }
   // Symbols of open positions too, so their contract size is known.
   for(int p = 0; p < PositionsTotal(); p++)
     {
      if(PositionGetTicket(p) == 0) continue;
      string s = PositionGetString(POSITION_SYMBOL);
      if(StringFind(seenSymbols, ";" + s + ";") >= 0) continue;
      seenSymbols += s + ";";
      if(symbols != "") symbols += ",";
      symbols += SymbolJson(s);
     }

   string body = "{\"server\":" + J(AccountInfoString(ACCOUNT_SERVER)) +
                 ",\"payload\":{\"account\":" + AccountJson() +
                 ",\"positions\":" + PositionsJson() +
                 ",\"orders\":" + OpenOrdersJson() +
                 ",\"deals\":[" + deals + "]" +
                 ",\"history_orders\":[" + orders + "]" +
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
   if(SymbolInfoInteger(market, SYMBOL_EXIST)) return market;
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
   g_cursorName = "JournalSync." + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "." + IntegerToString(StringLen(JournalAddress)) + "." + StringSubstr(ConnectorToken, StringLen(ConnectorToken) - 6);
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
      if(sent < BATCH_DEALS) break;
     }
   SendAllBars();
  }
//+------------------------------------------------------------------+
