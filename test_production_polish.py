import json
from decimal import Decimal
from django.test import TestCase, Client
from django.contrib.auth.models import User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils.text import slugify
from rest_framework.authtoken.models import Token
from bazaar.models import UserProfile, Book, Listing, MarketplaceReport, AdminNotification


class ProductionPolishVerificationTests(TestCase):
    def setUp(self):
        self.client = Client()
        self.seller_user = User.objects.create_user(username='polish_seller', password='Password123!')
        self.seller = UserProfile.objects.create(
            user=self.seller_user,
            full_name='Bilal Ahmed',
            phone_number='03001112233',
            city='Lahore',
            wallet_balance=Decimal('0.00'),
        )
        self.seller_token, _ = Token.objects.get_or_create(user=self.seller_user)

        self.buyer_user = User.objects.create_user(username='polish_buyer', password='Password123!')
        self.buyer = UserProfile.objects.create(
            user=self.buyer_user,
            full_name='Sana Tariq',
            phone_number='03114445566',
            city='Islamabad',
            wallet_balance=Decimal('100.00'),
        )
        self.buyer_token, _ = Token.objects.get_or_create(user=self.buyer_user)

        self.admin_user = User.objects.create_superuser(username='polish_admin', email='admin@bookzyai.pk', password='AdminPass123!')
        self.admin_token, _ = Token.objects.get_or_create(user=self.admin_user)

        self.book = Book.objects.create(
            isbn='978-969-123456-7',
            title='9th Class Physics Notes & Guide',
            author='Prof. Kamran',
            category='Punjab Board',
            education_board='Punjab Board',
            grade_class='Matric (9th - 10th)',
        )
        self.listing = Listing.objects.create(
            book=self.book,
            seller=self.seller,
            condition='Good',
            price=Decimal('0.00'),
            is_free=True,
            city='Lahore',
            status='active',
            pdf_binary=b'%PDF-1.4\n%Sample study notes PDF content\n%%EOF',
            pdf_filename='physics_notes.pdf',
        )

    def test_01_homepage_clean_of_demo_clutter_and_honest_trust_claims(self):
        res = self.client.get('/')
        self.assertEqual(res.status_code, 200)
        html = res.content.decode('utf-8')

        # Demo clutter & public admin login removed
        for forbidden in [
            'Quick User Switcher',
            'Student User',
            'Admin Staff Login',
            'onboard-view-admin',
            'Sample Books (Click to Test Instant Lookup)',
            'Sponsor Name',
            'Rs. 150',
            '50,000+',
            'escrow',
            'Escrow',
            'encrypted',
            'Jab tak',
            'rabta nahi kiya',
            'baat nahi bani',
            'cancel kar diya',
            'sale ho gayi',
        ]:
            self.assertNotIn(forbidden, html, f"Forbidden string still in homepage HTML: {forbidden}")

        # Honest trust claims & First 2 Free Contact Unlocks banner
        self.assertIn('First 2 Contact Unlocks Free', html)
        self.assertIn('Refundable Contact Security Deposit', html)
        self.assertIn('Verified Student Marketplace', html)
        self.assertIn('Built for Pakistani School, College &amp; University Students', html)

    def test_02_cities_and_simplified_categories(self):
        res = self.client.get('/')
        self.assertEqual(res.status_code, 200)
        html = res.content.decode('utf-8')

        self.assertNotIn('<option value="Balochistan">', html)
        self.assertNotIn('<option value="Balochistan (All Cities)">', html)

        required_cities = [
            'Gilgit', 'Abbottabad', 'Sargodha', 'Sukkur', 'Quetta',
            'Bahawalpur', 'Multan', 'Faisalabad', 'Rawalpindi',
            'Islamabad', 'Lahore', 'Karachi', 'Peshawar', 'Sialkot', 'Gujranwala'
        ]
        for city in required_cities:
            self.assertIn(f'<option value="{city}"', html, f"Missing city option: {city}")

        for cat_btn in [
            'All Books', 'Punjab Board', 'Federal Board', 'Sindh &amp; KPK',
            'Medical &amp; MBBS', 'Engineering &amp; IT', 'Novels &amp; Literature', 'Free Study PDFs'
        ]:
            self.assertIn(cat_btn, html, f"Missing category bar item: {cat_btn}")

        self.assertNotIn('<option value="Story Books">', html)
        self.assertNotIn('<option value="Fiction">', html)
        self.assertNotIn('<option value="General Fiction &amp; Non-Fiction">', html)

        # Test category filter endpoint
        r_novels = self.client.get('/api/listings/?category=Novels%20%26%20Literature')
        self.assertEqual(r_novels.status_code, 200)
        r_pb = self.client.get('/api/listings/?category=Punjab%20Board')
        self.assertEqual(r_pb.status_code, 200)
        self.assertTrue(any(item['id'] == self.listing.id for item in r_pb.json()))

    def test_03_copyright_declaration_required_for_pdf_upload(self):
        res = self.client.get('/')
        html = res.content.decode('utf-8')
        self.assertIn('sell-pdf-copyright-confirm', html)
        self.assertIn('Max 5 MB', html)
        self.assertIn('Uploading scanned textbooks or copyrighted books is strictly prohibited.', html)
        self.assertIn('I certify that this PDF contains ONLY my own handwritten/typed notes', html)
        self.assertIn('Student Notes / Original PDF (Copyright-Safe)', html)

        pdf_bytes = b'%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF'
        pdf_file = SimpleUploadedFile('my_notes.pdf', pdf_bytes, content_type='application/pdf')
        headers = {'HTTP_AUTHORIZATION': f'Token {self.seller_token.key}'}

        # (a) > 5 MB PDF rejected with HTTP 400 on create and edit
        oversized_bytes = b'%PDF-1.4\n' + (b'A' * (5 * 1024 * 1024 + 64))
        oversized_pdf = SimpleUploadedFile('huge_notes.pdf', oversized_bytes, content_type='application/pdf')
        res_oversized = self.client.post('/api/listings/create/', {
            'title': 'Huge Study Notes',
            'author': 'Bilal Ahmed',
            'price': '0',
            'is_free': 'true',
            'city': 'Lahore',
            'category': 'Free Study PDFs',
            'copyright_confirmed': '1',
            'soft_copy_pdf': oversized_pdf,
        }, **headers)
        self.assertEqual(res_oversized.status_code, 400)
        self.assertIn('5 mb', res_oversized.json().get('error', '').lower())

        oversized_pdf_edit = SimpleUploadedFile('huge_notes_edit.pdf', oversized_bytes, content_type='application/pdf')
        res_oversized_edit = self.client.post(f'/api/listings/{self.listing.id}/edit/', {
            'copyright_confirmed': '1',
            'soft_copy_pdf': oversized_pdf_edit,
        }, **headers)
        self.assertEqual(res_oversized_edit.status_code, 400)

        # (b) <= 5 MB PDF without copyright_confirmed='1' rejected with HTTP 400 on create and edit
        res_blocked = self.client.post('/api/listings/create/', {
            'title': 'Self Written Physics Notes',
            'author': 'Bilal Ahmed',
            'price': '0',
            'is_free': 'true',
            'city': 'Lahore',
            'category': 'Free Study PDFs',
            'soft_copy_pdf': pdf_file,
        }, **headers)
        self.assertEqual(res_blocked.status_code, 400)
        self.assertIn('copyright', res_blocked.json().get('error', '').lower())

        pdf_file_edit_blocked = SimpleUploadedFile('my_notes_edit.pdf', pdf_bytes, content_type='application/pdf')
        res_edit_blocked = self.client.post(f'/api/listings/{self.listing.id}/edit/', {
            'soft_copy_pdf': pdf_file_edit_blocked,
        }, **headers)
        self.assertEqual(res_edit_blocked.status_code, 400)
        self.assertIn('copyright', res_edit_blocked.json().get('error', '').lower())

        # Piracy keyword/title filter blocks commercial textbook/novel scans with HTTP 400
        for bad_title, bad_filename in [
            ('Physics Full Book Scan', 'physics_notes.pdf'),
            ('Clean Title', 'pirated_edition.pdf'),
            ('Complete Textbook PDF Edition', 'notes.pdf'),
            ('Bestselling Novel Full Download', 'novel.pdf'),
        ]:
            bad_pdf = SimpleUploadedFile(bad_filename, pdf_bytes, content_type='application/pdf')
            res_piracy = self.client.post('/api/listings/create/', {
                'title': bad_title,
                'author': 'Bilal Ahmed',
                'price': '0',
                'is_free': 'true',
                'city': 'Lahore',
                'category': 'Free Study PDFs',
                'copyright_confirmed': '1',
                'soft_copy_pdf': bad_pdf,
            }, **headers)
            self.assertEqual(res_piracy.status_code, 400, f"Expected piracy filter 400 for {bad_title} / {bad_filename}")
            self.assertIn('copyright rules', res_piracy.json().get('error', '').lower())

        # (c) Valid <= 5 MB study notes PDF with copyright_confirmed='1' succeeds and downloads cleanly
        pdf_file2 = SimpleUploadedFile('my_notes.pdf', pdf_bytes, content_type='application/pdf')
        res_ok = self.client.post('/api/listings/create/', {
            'title': 'Self Written Physics Notes',
            'author': 'Bilal Ahmed',
            'price': '0',
            'is_free': 'true',
            'city': 'Lahore',
            'category': 'Free Study PDFs',
            'copyright_confirmed': '1',
            'soft_copy_pdf': pdf_file2,
        }, **headers)
        self.assertEqual(res_ok.status_code, 201, res_ok.content)
        created_id = res_ok.json()['listing']['id']
        dl_res = self.client.get(f'/api/listings/{created_id}/download-pdf/')
        self.assertEqual(dl_res.status_code, 200)
        self.assertEqual(dl_res['Content-Type'], 'application/pdf')
        self.assertEqual(dl_res.content, pdf_bytes)

        # Also verify edit_listing with <= 5 MB PDF and copyright_confirmed='1' succeeds
        updated_bytes = b'%PDF-1.4\n%Updated student notes\n%%EOF'
        pdf_file_edit_ok = SimpleUploadedFile('updated_notes.pdf', updated_bytes, content_type='application/pdf')
        res_edit_ok = self.client.post(f'/api/listings/{created_id}/edit/', {
            'copyright_confirmed': '1',
            'soft_copy_pdf': pdf_file_edit_ok,
        }, **headers)
        self.assertEqual(res_edit_ok.status_code, 200, res_edit_ok.content)
        dl_res2 = self.client.get(f'/api/listings/{created_id}/download-pdf/')
        self.assertEqual(dl_res2.status_code, 200)
        self.assertEqual(dl_res2.content, updated_bytes)

    def test_04_copyright_report_routes_to_admin_reports(self):
        buyer_headers = {'HTTP_AUTHORIZATION': f'Token {self.buyer_token.key}'}
        res = self.client.post('/api/reports/submit/', json.dumps({
            'listing_id': self.listing.id,
            'report_type': 'copyright_piracy',
            'description': 'Suspected copyrighted textbook PDF.'
        }), content_type='application/json', **buyer_headers)
        self.assertEqual(res.status_code, 201)

        admin_headers = {'HTTP_AUTHORIZATION': f'Token {self.admin_token.key}'}
        admin_reports = self.client.get('/api/admin/reports/?report_type=copyright_piracy', **admin_headers)
        self.assertEqual(admin_reports.status_code, 200)
        self.assertGreaterEqual(admin_reports.json()['total'], 1)
        self.assertTrue(AdminNotification.objects.filter(listing=self.listing).exists())

    def test_05_seo_book_detail_page_sitemap_and_robots(self):
        expected_slug = slugify(self.book.title)
        detail_url = f'/book/{self.listing.id}/{expected_slug}/'

        res = self.client.get(detail_url)
        self.assertEqual(res.status_code, 200)
        html = res.content.decode('utf-8')
        self.assertIn('<title>9th Class Physics Notes &amp; Guide', html)
        self.assertIn('name="description"', html)
        self.assertIn('property="og:title"', html)
        self.assertIn('property="og:description"', html)
        self.assertIn('property="og:image"', html)
        self.assertIn(self.book.isbn, html)
        self.assertIn('Unlock', html)
        self.assertIn('Download PDF', html)
        self.assertIn('Report Copyright / Piracy', html)
        # Seller phone must remain masked on public SEO page
        self.assertNotIn('03001112233', html)

        # Redirect from /book/<id>/
        redir = self.client.get(f'/book/{self.listing.id}/')
        self.assertEqual(redir.status_code, 301)
        self.assertIn(detail_url, redir['Location'])

        # Sitemap XML
        sm = self.client.get('/sitemap.xml')
        self.assertEqual(sm.status_code, 200)
        self.assertIn('application/xml', sm['Content-Type'])
        sm_xml = sm.content.decode('utf-8')
        self.assertIn(f'https://bookzyai.pk{detail_url}', sm_xml)

        # Robots.txt
        rb = self.client.get('/robots.txt')
        self.assertEqual(rb.status_code, 200)
        rb_txt = rb.content.decode('utf-8')
        self.assertIn('Sitemap: https://bookzyai.pk/sitemap.xml', rb_txt)
        self.assertIn('Disallow: /admin-panel/', rb_txt)

    def test_06_core_registration_and_three_way_payment_preserved(self):
        # 1st attempt registration
        reg_res = self.client.post('/api/auth/register/', json.dumps({
            'full_name': 'Hamza Ali',
            'phone_number': '03219998877',
            'city': 'Rawalpindi',
            'password': 'Pass1234'
        }), content_type='application/json')
        self.assertEqual(reg_res.status_code, 201)
        tok = reg_res.json()['token']
        auth_h = {'HTTP_AUTHORIZATION': f'Token {tok}'}

        # /api/auth/me returns real DB wallet balance
        me_res = self.client.get('/api/auth/me/', **auth_h)
        self.assertEqual(me_res.status_code, 200)
        self.assertEqual(Decimal(str(me_res.json()['wallet_balance'])), Decimal('100.00'))

        # Create another listing to test 3rd unlock with promo coupon BOOKZYFREE
        b2 = Book.objects.create(isbn='978-969-111111-1', title='Calculus Made Easy', author='Thompson')
        l2 = Listing.objects.create(book=b2, seller=self.seller, price=Decimal('400.00'), city='Lahore', status='active')
        b3 = Book.objects.create(isbn='978-969-222222-2', title='Linear Algebra', author='Strang')
        l3 = Listing.objects.create(book=b3, seller=self.seller, price=Decimal('500.00'), city='Lahore', status='active')

        # Exhaust 2 free trial unlocks
        self.assertEqual(self.client.post('/api/unlocks/request/', json.dumps({'listing_id': self.listing.id, 'payment_method': 'free_trial'}), content_type='application/json', **auth_h).status_code, 201)
        self.assertEqual(self.client.post('/api/unlocks/request/', json.dumps({'listing_id': l2.id, 'payment_method': 'free_trial'}), content_type='application/json', **auth_h).status_code, 201)

        # 3rd unlock with BOOKZYFREE promo coupon succeeds
        r3 = self.client.post('/api/unlocks/request/', json.dumps({'listing_id': l3.id, 'coupon_code': 'BOOKZYFREE'}), content_type='application/json', **auth_h)
        self.assertEqual(r3.status_code, 201)
        self.assertEqual(r3.json()['seller_contact']['phone_number'], '03001112233')
