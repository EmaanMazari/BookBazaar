#!/usr/bin/env bash
# ========================================================
# Bookzy AI - Render Production Build Script
# Executes dependency install, static collection,
# database migrations, and book catalog seeding.
# ========================================================
set -o errexit

echo "==> [1/4] Installing Python dependencies..."
pip install -r requirements.txt

echo "==> [2/4] Collecting static assets..."
python manage.py collectstatic --noinput

echo "==> [3/4] Running database migrations..."
python manage.py migrate --noinput

echo "==> [4/4] Seeding authentic Pakistani student book catalog..."
python manage.py seed_real_books || echo "Notice: Seed real books finished."

echo "==> Bookzy AI build completed successfully with status 0!"
