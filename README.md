StacksFinancial Mock Admin Server (Node + Express + SQLite)

Setup:
  cd mock-bank-server
  npm install
  node server.js

The server will create a `bank.db` SQLite file on first run.
Seeded admin user: username "admin", password "adminpass" (PLEASE change after first run)

Environment:
  You can set JWT_SECRET env var to a stronger secret before starting:
     export JWT_SECRET="your_secret_here"
