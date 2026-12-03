import os
import sys
import logging
from django.apps import AppConfig
from django.db.models.signals import post_migrate
from django.db.backends.signals import connection_created

logger = logging.getLogger('bazaar')


def configure_sqlite_pragmas(sender, connection, **kwargs):
    """
    Enables SQLite WAL journal mode and normal synchronous mode for zero-lock concurrency.
    Ensures account registration and checkout succeed on the very first try without 'database is locked'.
    """
    if connection.vendor == 'sqlite':
        try:
            with connection.cursor() as cursor:
                cursor.execute("PRAGMA journal_mode=WAL;")
                cursor.execute("PRAGMA synchronous=NORMAL;")
                cursor.execute("PRAGMA busy_timeout=30000;")
        except Exception as e:
            logger.debug(f"SQLite PRAGMA configuration notice: {e}")


def sync_admin_superuser(*args, **kwargs):
    """
    Ensures admin superuser is initialized and synced with ADMIN_PASSWORD environment variable
    across Render deployments.
    - If os.environ.get("ADMIN_PASSWORD") is set on Render, the admin password is automatically
      synced to that environment variable.
    - If already set in the database and ADMIN_PASSWORD is NOT configured in environment,
      keeps the existing password intact (never overwrites a changed password back to admin123).
    - If user does not exist or has no usable password, initializes with 'admin123'.
    - Ensures admin has is_superuser=True and is_staff=True.
    - Ensures admin UserProfile exists.
    - Completely safe and non-blocking: wrapped in try-except so it never interrupts migrations or static builds.
    """
    # Prevent running during test suites, static collection, or migrations planning
    if any(cmd in sys.argv for cmd in ['makemigrations', 'collectstatic', 'test', 'pytest']):
        return

    try:
        from django.contrib.auth.models import User
        from django.db import connection

        existing_tables = connection.introspection.table_names()
        if 'auth_user' not in existing_tables:
            return

        admin_user, created = User.objects.get_or_create(username='admin')
        env_admin_pwd = os.environ.get("ADMIN_PASSWORD")

        if env_admin_pwd:
            admin_user.set_password(env_admin_pwd)
            admin_user.is_superuser = True
            admin_user.is_staff = True
            if not admin_user.email:
                admin_user.email = 'admin@bookbazaar.pk'
            admin_user.save()
            logger.info("Admin superuser password synchronized with ADMIN_PASSWORD environment variable.")
        elif created or not admin_user.has_usable_password():
            admin_user.set_password('admin123')
            admin_user.is_superuser = True
            admin_user.is_staff = True
            if not admin_user.email:
                admin_user.email = 'admin@bookbazaar.pk'
            admin_user.save()
            logger.info("Admin superuser initialized with default password.")
        else:
            # Existing password preserved without overwriting!
            needs_update = False
            if not admin_user.is_superuser:
                admin_user.is_superuser = True
                needs_update = True
            if not admin_user.is_staff:
                admin_user.is_staff = True
                needs_update = True
            if needs_update:
                admin_user.save(update_fields=['is_superuser', 'is_staff'])

        # Ensure UserProfile exists for admin
        if 'bazaar_userprofile' in existing_tables:
            from bazaar.models import UserProfile
            from decimal import Decimal
            UserProfile.objects.get_or_create(
                user=admin_user,
                defaults={
                    'full_name': 'System Administrator',
                    'phone_number': '03000000000',
                    'city': 'Islamabad',
                    'campus_or_area': 'National Operations Center',
                    'user_type': 'admin',
                    'wallet_balance': Decimal('150.00')
                }
            )

    except Exception as e:
        logger.debug(f"Admin superuser sync notice: {e}")


def sync_seeded_books(*args, **kwargs):
    """Ensures the 6 authentic 9th-12th free study books and catalog are seeded after migrations."""
    if any(cmd in sys.argv for cmd in ['makemigrations', 'collectstatic', 'test', 'pytest']):
        return
    try:
        from django.db import connection
        existing_tables = connection.introspection.table_names()
        if 'bazaar_listing' not in existing_tables or 'bazaar_book' not in existing_tables:
            return
        from django.core.management import call_command
        call_command('seed_real_books')
    except Exception as e:
        logger.debug(f"Seed real books post_migrate notice: {e}")


class BazaarConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'bazaar'

    def ready(self):
        try:
            # Register signal to configure SQLite WAL mode on DB connection
            connection_created.connect(configure_sqlite_pragmas)
            # Register signal so admin password sync runs automatically after migrations
            post_migrate.connect(sync_admin_superuser, sender=self)
            post_migrate.connect(sync_seeded_books, sender=self)
        except Exception as e:
            logger.debug(f"Signal registration notice: {e}")
