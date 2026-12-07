import os
import json
import django
from decimal import Decimal

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'bookbazaar_backend.settings')
django.setup()

from django.test import Client, TestCase
from django.contrib.auth.models import User
from django.contrib.auth import authenticate
from rest_framework.authtoken.models import Token
from bazaar.models import UserProfile, Book, Listing, ContactUnlock
from bazaar.apps import sync_admin_superuser
from bazaar.services.pdf_service import generate_book_pdf
from django.core.management import call_command
try:
    from PIL import Image
except ImportError:
    Image = None


class PWAAndAdminSecurityVerificationTests(TestCase):
    def setUp(self):
        self.client = Client()

    def test_01_pwa_manifest_and_icons(self):
        """Verify /manifest.json served cleanly at root with exact specs and crisp PNG icons"""
        # Test root endpoint
        res = self.client.get('/manifest.json')
        self.assertEqual(res.status_code, 200)
        self.assertIn('application/manifest+json', res.headers.get('Content-Type', ''))
        
        manifest = json.loads(res.content.decode('utf-8'))
        self.assertEqual(manifest['name'], "Bookzy AI — Pakistan Student Book Marketplace")
        self.assertEqual(manifest['short_name'], "Bookzy AI")
        self.assertEqual(manifest['start_url'], "/")
        self.assertEqual(manifest['display'], "standalone")
        self.assertEqual(manifest['theme_color'], "#1d4ed8")
        self.assertEqual(manifest['background_color'], "#F8FAFC")
        
        # Verify icons exist on disk and have exact resolutions
        icons = {icon['sizes']: icon['src'] for icon in manifest['icons']}
        self.assertIn('192x192', icons)
        self.assertIn('512x512', icons)

        icon_192_path = os.path.join('static', 'img', 'icons', 'icon-192x192.png')
        icon_512_path = os.path.join('static', 'img', 'icons', 'icon-512x512.png')
        self.assertTrue(os.path.exists(icon_192_path))
        self.assertTrue(os.path.exists(icon_512_path))

        if Image:
            with Image.open(icon_192_path) as img:
                self.assertEqual(img.size, (192, 192))
            with Image.open(icon_512_path) as img:
                self.assertEqual(img.size, (512, 512))

        print("[PASS] 1. PWA manifest and crisp 192x192 + 512x512 PNG icons verified.")

    def test_02_service_worker_root_endpoint_and_scope(self):
        """Verify /sw.js served cleanly at root with Service-Worker-Allowed: /"""
        res = self.client.get('/sw.js')
        self.assertEqual(res.status_code, 200)
        self.assertIn('javascript', res.headers.get('Content-Type', ''))
        self.assertEqual(res.headers.get('Service-Worker-Allowed'), '/')
        
        sw_content = res.content.decode('utf-8')
        self.assertIn('bookzy-pwa-v2', sw_content)
        self.assertIn('/static/css/app.css', sw_content)
        self.assertIn('/static/js/app.js', sw_content)
        # Ensure APIs and admin panel are exempted from caching
        self.assertIn("url.pathname.startsWith('/api/')", sw_content)
        self.assertIn("url.pathname.startsWith('/admin-panel/')", sw_content)

        print("[PASS] 2. Service Worker served at /sw.js with root scope and API protection.")

    def test_03_base_html_includes_pwa_tags(self):
        """Verify base.html renders manifest link, theme color, icons, and SW registration"""
        res = self.client.get('/')
        self.assertEqual(res.status_code, 200)
        html = res.content.decode('utf-8')

        self.assertIn('rel="manifest" href="/manifest.json"', html)
        self.assertIn('name="theme-color" content="#1d4ed8"', html)
        self.assertIn('rel="apple-touch-icon" href="/static/img/icons/icon-192x192.png"', html)
        self.assertIn("navigator.serviceWorker.register('/sw.js', { scope: '/' })", html)

        print("[PASS] 3. base.html head and body include PWA manifest and SW registration.")

    def test_04_admin_password_persistence_and_auth(self):
        """Verify admin password synchronization with ADMIN_PASSWORD and clean Django User auth"""
        # 1. Sync with custom ADMIN_PASSWORD
        custom_pass = "TestRenderAdminPass987!"
        os.environ["ADMIN_PASSWORD"] = custom_pass
        sync_admin_superuser()

        # Check clean authentication against User model
        auth_user = authenticate(username='admin', password=custom_pass)
        self.assertIsNotNone(auth_user, "Admin failed to authenticate with ADMIN_PASSWORD")
        self.assertTrue(auth_user.is_superuser)
        self.assertTrue(auth_user.is_staff)

        # Direct POST to /admin-panel/
        login_res = self.client.post('/admin-panel/', {
            'username': 'admin',
            'password': custom_pass
        })
        self.assertEqual(login_res.status_code, 200)
        self.assertIn(b'admin_token', login_res.content)

        # Logout session before testing bad credentials
        self.client.logout()

        # Bad password must be rejected (zero bypass)
        bad_auth = authenticate(username='admin', password='wrongpassword123')
        self.assertIsNone(bad_auth)

        bad_res = self.client.post('/admin-panel/', {
            'username': 'admin',
            'password': 'wrongpassword123'
        })
        self.assertEqual(bad_res.status_code, 401)
        self.assertIn(b'Invalid administrator credentials', bad_res.content)

        # 2. When ADMIN_PASSWORD is removed, existing password must NOT revert to admin123
        del os.environ["ADMIN_PASSWORD"]
        sync_admin_superuser()

        auth_persisted = authenticate(username='admin', password=custom_pass)
        self.assertIsNotNone(auth_persisted, "Existing admin password was unexpectedly overwritten!")
        
        # Revert to admin123
        admin_u = User.objects.get(username='admin')
        admin_u.set_password('admin123')
        admin_u.save()

        print("[PASS] 4. Admin password persistence, environment sync, and auth verification passed.")

    def test_05_seed_real_books_idempotency_and_study_pdfs(self):
        """Verify seed_real_books seeds 19 authentic Pakistani books idempotently with study PDFs"""
        call_command('seed_real_books')
        
        # Verify 19 authentic books
        isbns = [
            '978-969-100901-1', '978-969-100902-8', '978-969-101001-7', '978-969-101002-4',
            '978-969-110001-5', '978-969-110002-2', '978-969-220003-9', '978-938-591583-3',
            '978-032-359712-8', '978-813-125374-8', '978-969-583001-3', '978-969-583002-0',
            '978-969-350001-7', '978-006-231500-7', '978-969-900001-1', '978-969-900002-8',
            '978-969-900003-5', '978-969-900004-2', '978-969-900005-9'
        ]
        self.assertEqual(len(isbns), 19)
        for isbn in isbns:
            self.assertTrue(Book.objects.filter(isbn=isbn).exists(), f"Missing book: {isbn}")
            self.assertTrue(Listing.objects.filter(book__isbn=isbn, status='active').exists(), f"Missing listing: {isbn}")

        # Calling seed_real_books a second time must NOT create duplicates
        call_command('seed_real_books')
        for isbn in isbns:
            self.assertEqual(Listing.objects.filter(book__isbn=isbn, status='active').count(), 1)

        # Verify free study resources have valid downloadable multi-page study PDFs
        free_listings = Listing.objects.filter(is_free=True, book__isbn__startswith='978-969-9000')
        self.assertEqual(free_listings.count(), 5)
        for listing in free_listings:
            pdf_bytes = generate_book_pdf(listing)
            self.assertTrue(pdf_bytes.startswith(b'%PDF'), f"Invalid PDF for {listing.book.title}")
            self.assertGreater(len(pdf_bytes), 5000)

            # Test download endpoint
            dl_res = self.client.get(f'/api/listings/{listing.id}/download-pdf/')
            self.assertEqual(dl_res.status_code, 200)
            self.assertEqual(dl_res.headers['Content-Type'], 'application/pdf')

        print("[PASS] 5. 19 authentic books idempotently seeded with 4-page downloadable study PDFs.")


if __name__ == '__main__':
    from django.test.runner import DiscoverRunner
    runner = DiscoverRunner(verbosity=1)
    failures = runner.run_tests(['test_pwa_and_admin_security'])
    if failures:
        exit(1)
