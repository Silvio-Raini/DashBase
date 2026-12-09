#!/bin/sh
set -eu

cd /app

echo "running database migrations"
./server/node_modules/.bin/tsx server/src/db/migrate.ts

echo "starting DashBase"
exec ./server/node_modules/.bin/tsx server/src/index.ts
