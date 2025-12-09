// server.js - StacksFinancial mock admin backend
const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const bodyParser = require('body-parser');
const cors = require('cors');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = express();
app.use(cors());
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, 'public')));

const DB_FILE = path.join(__dirname, 'bank.db');
const db = new sqlite3.Database(DB_FILE);
const JWT_SECRET = process.env.JWT_SECRET || 'stacks-demo-secret';

// Initialize DB
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE,
    password_hash TEXT,
    is_admin INTEGER DEFAULT 0
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS clients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    email TEXT
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER,
    nickname TEXT,
    account_number TEXT UNIQUE,
    currency TEXT,
    balance_cents INTEGER DEFAULT 0,
    FOREIGN KEY(client_id) REFERENCES clients(id)
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER,
    type TEXT,
    amount_cents INTEGER,
    note TEXT,
    created_at TEXT,
    FOREIGN KEY(account_id) REFERENCES accounts(id)
  )`);
});

// Seed admin user
function seedAdmin() {
  db.get('SELECT COUNT(*) as c FROM users', (err, row) => {
    if (err) return console.error(err);
    if (row.c === 0) {
      const pw = 'adminpass'; // change after first run
      const hash = bcrypt.hashSync(pw, 10);
      db.run('INSERT INTO users (username, password_hash, is_admin) VALUES (?,?,1)', ['admin', hash], (e) => {
        if (e) return console.error(e);
        console.log('Seeded admin user: admin / adminpass (change me)');
      });
    }
  });
}
seedAdmin();

function ensureAdmin(req, res, next) {
  const h = req.headers.authorization;
  if (!h) return res.status(401).json({error:'Missing token'});
  const token = h.replace('Bearer ','').trim();
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (!payload.is_admin) return res.status(403).json({error:'Admin required'});
    req.user = payload;
    next();
  } catch (e) { return res.status(401).json({error:'Invalid token'}); }
}

function ensureAuth(req, res, next) {
  const h = req.headers.authorization;
  if (!h) return res.status(401).json({error:'Missing token'});
  const token = h.replace('Bearer ','').trim();
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload;
    next();
  } catch (e) { return res.status(401).json({error:'Invalid token'}); }
}

// Helpers
function cents(n) { return Math.round(Number(n) * 100); }
function fmt(c) { return (c/100).toFixed(2); }

// Auth: login
app.post('/auth/login', (req,res)=>{
  const {username, password} = req.body;
  if (!username || !password) return res.status(400).json({error:'username/password required'});
  db.get('SELECT * FROM users WHERE username = ?', [username], (err,row)=>{
    if (err) return res.status(500).json({error:err.message});
    if (!row) return res.status(401).json({error:'Invalid credentials'});
    if (!bcrypt.compareSync(password, row.password_hash)) return res.status(401).json({error:'Invalid credentials'});
    const token = jwt.sign({ id: row.id, username: row.username, is_admin: !!row.is_admin }, JWT_SECRET, {expiresIn:'12h'});
    res.json({ token, is_admin: !!row.is_admin });
  });
});

// Admin: create user (admin only)
app.post('/auth/register', ensureAdmin, (req,res)=>{
  const { username, password, is_admin } = req.body;
  if (!username || !password) return res.status(400).json({error:'username/password required'});
  const hash = bcrypt.hashSync(password, 10);
  db.run('INSERT INTO users (username, password_hash, is_admin) VALUES (?,?,?)', [username, hash, is_admin ? 1 : 0], function(err){
    if (err) return res.status(500).json({error:err.message});
    res.json({ id: this.lastID, username });
  });
});

// Clients CRUD (admin)
app.post('/clients', ensureAdmin, (req,res)=>{
  const { name, email } = req.body;
  if (!name) return res.status(400).json({error:'name required'});
  db.run('INSERT INTO clients (name,email) VALUES (?,?)', [name,email||''], function(err){
    if (err) return res.status(500).json({error:err.message});
    res.json({ id: this.lastID, name, email });
  });
});

app.get('/clients', ensureAuth, (req,res)=>{
  db.all('SELECT * FROM clients ORDER BY id DESC', (err, rows)=>{
    if (err) return res.status(500).json({error:err.message});
    res.json(rows);
  });
});

// Create account for client (admin)
app.post('/accounts', ensureAdmin, (req,res)=>{
  const { client_id, nickname, currency, starting_balance } = req.body;
  if (!client_id || !currency) return res.status(400).json({error:'client_id and currency required'});
  const acctNum = String(Math.floor(1000000000 + Math.random()*9000000000));
  const cents = Math.round((starting_balance || 0) * 100);
  db.run('INSERT INTO accounts (client_id,nickname,account_number,currency,balance_cents) VALUES (?,?,?,?,?)',
    [client_id, nickname||'Account', acctNum, currency, cents], function(err){
      if (err) return res.status(500).json({error:err.message});
      const acctId = this.lastID;
      const now = new Date().toISOString();
      db.run('INSERT INTO transactions (account_id,type,amount_cents,note,created_at) VALUES (?,?,?,?,?)',
        [acctId, 'seed', cents, 'Seed balance', now]);
      res.json({ id: acctId, account_number: acctNum, balance: (cents/100).toFixed(2) });
    });
});

// List accounts (auth)
app.get('/accounts', ensureAuth, (req,res)=>{
  db.all('SELECT a.*, c.name as client_name FROM accounts a LEFT JOIN clients c ON c.id = a.client_id ORDER BY a.id DESC', (err, rows)=>{
    if (err) return res.status(500).json({error:err.message});
    res.json(rows.map(r=> ({ ...r, balance: fmt(r.balance_cents) })));
  });
});

// Set balance (admin)
app.post('/set-balance', ensureAdmin, (req,res)=>{
  const { account_id, balance } = req.body;
  if (typeof account_id === 'undefined' || typeof balance === 'undefined') return res.status(400).json({error:'account_id and balance required'});
  const centsVal = Math.round(Number(balance)*100);
  db.get('SELECT * FROM accounts WHERE id = ?', [account_id], (err, acc)=>{
    if (err) return res.status(500).json({error:err.message});
    if (!acc) return res.status(404).json({error:'Account not found'});
    const diff = centsVal - acc.balance_cents;
    db.run('UPDATE accounts SET balance_cents = ? WHERE id = ?', [centsVal, account_id], function(err2){
      if (err2) return res.status(500).json({error:err2.message});
      const now = new Date().toISOString();
      const type = diff>=0 ? 'admin_credit' : 'admin_debit';
      db.run('INSERT INTO transactions (account_id,type,amount_cents,note,created_at) VALUES (?,?,?,?,?)', [account_id, type, diff, 'Admin set balance', now]);
      res.json({ success:true, new_balance: (centsVal/100).toFixed(2) });
    });
  });
});

// Deposit/Withdraw (admin)
app.post('/deposit', ensureAdmin, (req,res)=>{
  const { account_id, amount, note } = req.body;
  if (!account_id || typeof amount === 'undefined') return res.status(400).json({error:'account_id and amount required'});
  const centsAmt = Math.round(Number(amount)*100);
  db.get('SELECT * FROM accounts WHERE id = ?', [account_id], (err, acc)=>{
    if (err) return res.status(500).json({error:err.message});
    if (!acc) return res.status(404).json({error:'Account not found'});
    const newBal = acc.balance_cents + centsAmt;
    db.run('UPDATE accounts SET balance_cents = ? WHERE id = ?', [newBal, account_id], function(err2){
      if (err2) return res.status(500).json({error:err2.message});
      const now = new Date().toISOString();
      db.run('INSERT INTO transactions (account_id,type,amount_cents,note,created_at) VALUES (?,?,?,?,?)',[account_id,'deposit',centsAmt,note||'Deposit',now]);
      res.json({ success:true, new_balance: (newBal/100).toFixed(2) });
    });
  });
});

app.post('/withdraw', ensureAdmin, (req,res)=>{
  const { account_id, amount, note } = req.body;
  if (!account_id || typeof amount === 'undefined') return res.status(400).json({error:'account_id and amount required'});
  const centsAmt = Math.round(Number(amount)*100);
  db.get('SELECT * FROM accounts WHERE id = ?', [account_id], (err, acc)=>{
    if (err) return res.status(500).json({error:err.message});
    if (!acc) return res.status(404).json({error:'Account not found'});
    if (acc.balance_cents < centsAmt) return res.status(400).json({error:'Insufficient funds'});
    const newBal = acc.balance_cents - centsAmt;
    db.run('UPDATE accounts SET balance_cents = ? WHERE id = ?', [newBal, account_id], function(err2){
      if (err2) return res.status(500).json({error:err2.message});
      const now = new Date().toISOString();
      db.run('INSERT INTO transactions (account_id,type,amount_cents,note,created_at) VALUES (?,?,?,?,?)',[account_id,'withdraw',-centsAmt,note||'Withdraw',now]);
      res.json({ success:true, new_balance: (newBal/100).toFixed(2) });
    });
  });
});

// Transactions list for an account (auth)
app.get('/transactions', ensureAuth, (req,res)=>{
  const { account_id } = req.query;
  if (!account_id) return res.status(400).json({error:'account_id required'});
  db.all('SELECT * FROM transactions WHERE account_id = ? ORDER BY id DESC LIMIT 200', [account_id], (err, rows)=>{
    if (err) return res.status(500).json({error:err.message});
    res.json(rows.map(r=> ({ ...r, amount: (r.amount_cents/100).toFixed(2) })));
  });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, ()=> console.log('StacksFinancial mock admin server running on http://localhost:'+PORT));
