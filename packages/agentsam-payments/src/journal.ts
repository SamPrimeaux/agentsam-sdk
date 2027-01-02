import { checkedCurrency, checkedMinor, checkedText, type Database, type PaymentEnvironment } from './ledger.js';
import { PaymentError } from './types.js';
export type LedgerCategory='asset'|'liability'|'equity'|'revenue'|'expense';
export interface JournalScope { accountId:string; environment:PaymentEnvironment; currency:string }
export interface JournalPosting { ledgerAccountId:string; side:'debit'|'credit'; amountMinor:number }
export interface JournalEntryInput extends JournalScope {
  idempotencyKey:string; sourceKind:string; sourceRef:string; occurredAt:number; postings:JournalPosting[];
}
const invalid=()=>new PaymentError('invalid_request','Invalid or conflicting journal entry.');
const makeId=(prefix:string)=>prefix+'_'+crypto.randomUUID().replaceAll('-','');
function scope(input:JournalScope):[string,PaymentEnvironment,string]{
  if(input.environment!=='live'&&input.environment!=='test') throw invalid();
  return [checkedText(input.accountId,128),input.environment,checkedCurrency(input.currency)];
}
export function createFinancialJournal(db:Database){
  return {
    async createAccount(input:JournalScope & {code:string;category:LedgerCategory}):Promise<string>{
      const key=scope(input),code=checkedText(input.code,100);
      if(!['asset','liability','equity','revenue','expense'].includes(input.category)) throw invalid();
      await db.prepare('INSERT INTO financial_ledger_accounts(id,account_id,environment,currency,code,category) VALUES(?,?,?,?,?,?) ON CONFLICT(account_id,environment,currency,code) DO NOTHING')
        .bind(makeId('fla'),...key,code,input.category).run();
      const row=await db.prepare('SELECT id,category FROM financial_ledger_accounts WHERE account_id=? AND environment=? AND currency=? AND code=?')
        .bind(...key,code).first<{id:string;category:string}>();
      if(!row||row.category!==input.category) throw invalid();
      return row.id;
    },
    async post(input:JournalEntryInput):Promise<string>{
      const key=scope(input), idem=checkedText(input.idempotencyKey,200), kind=checkedText(input.sourceKind,100), ref=checkedText(input.sourceRef);
      if(!db.batch || !Number.isSafeInteger(input.occurredAt)||input.occurredAt<=0||!Array.isArray(input.postings)||input.postings.length<2||input.postings.length>90) throw invalid();
      let balance=0n;
      const postings=input.postings.map(p=>{
        const amount=checkedMinor(p.amountMinor,1_000_000_000_000);
        if(p.side!=='debit'&&p.side!=='credit') throw invalid();
        balance+=BigInt(amount)*(p.side==='debit'?1n:-1n);
        return [checkedText(p.ledgerAccountId),p.side,amount] as const;
      });
      if(balance!==0n) throw invalid();
      const fingerprint=JSON.stringify([key,kind,ref,input.occurredAt,postings]);
      const entry=makeId('fje');
      const statements=[db.prepare('INSERT INTO financial_journal_entries(id,account_id,environment,currency,idempotency_key,source_kind,source_ref,occurred_at,request_fingerprint) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,environment,idempotency_key) DO NOTHING')
        .bind(entry,...key,idem,kind,ref,input.occurredAt,fingerprint)];
      postings.forEach(([account,side,amount],line)=>statements.push(db.prepare('INSERT INTO financial_journal_postings(entry_id,account_id,environment,currency,line,ledger_account_id,side,amount_minor) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM financial_journal_entries WHERE id=?)')
        .bind(entry,...key,line,account,side,amount,entry)));
      statements.push(db.prepare("UPDATE financial_journal_entries SET state='posted',posted_at=unixepoch() WHERE id=?").bind(entry));
      await db.batch(statements);
      const row=await db.prepare('SELECT id,state,request_fingerprint FROM financial_journal_entries WHERE account_id=? AND environment=? AND idempotency_key=?')
        .bind(key[0],key[1],idem).first<{id:string;state:string;request_fingerprint:string}>();
      if(!row||row.state!=='posted'||row.request_fingerprint!==fingerprint) throw invalid();
      return row.id;
    },
  };
}
