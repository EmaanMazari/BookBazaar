from django.test import TestCase, Client
from django.contrib.auth.models import User
from bazaar.models import UserProfile, Book, Listing
from decimal import Decimal

class BookBazaarAiTests(TestCase):
    def setUp(self):
        self.client = Client()

        # Create demo users
        self.user1 = User.objects.filter(username='student_bwp').first()
        if not self.user1:
            self.user1 = User.objects.create_user(username='student_bwp', password='password123')
        self.profile1, _ = UserProfile.objects.get_or_create(
            user=self.user1,
            defaults={
                'full_name': 'Bilal Ahmed', 'phone_number': '03001111111',
                'city': 'Bahawalpur', 'user_type': 'student', 'rating': Decimal('5.00'), 'total_reviews': 3
            }
        )

        self.user2 = User.objects.filter(username='student_lhr').first()
        if not self.user2:
            self.user2 = User.objects.create_user(username='student_lhr', password='password123')
        self.profile2, _ = UserProfile.objects.get_or_create(
            user=self.user2,
            defaults={
                'full_name': 'Ali Khan', 'phone_number': '03002222222',
                'city': 'Lahore', 'user_type': 'student', 'rating': Decimal('4.90'), 'total_reviews': 5
            }
        )

        # Create sample books
        self.book1, _ = Book.objects.get_or_create(
            isbn='9780133943030',
            defaults={
                'title': 'Software Engineering 10th Edition', 'author': 'Ian Sommerville',
                'category': 'Software Engineering', 'education_board': 'Higher Education / University',
                'grade_class': 'Bachelor / BS / Undergrad', 'subject': 'Software Engineering',
                'original_retail_price': Decimal('2400.00')
            }
        )

        self.book2, _ = Book.objects.get_or_create(
            isbn='9789695840130',
            defaults={
                'title': 'Physics for Class 12', 'author': 'Punjab Textbook Board',
                'category': 'FSc / Matric / O & A Level', 'education_board': 'Punjab Board',
                'grade_class': 'Intermediate / FSc / ICS (11th - 12th)', 'subject': 'Physics',
                'original_retail_price': Decimal('420.00')
            }
        )

        # Create listings
        self.listing1 = Listing.objects.create(
            book=self.book1, seller=self.profile2, condition='Like New',
            price=Decimal('850.00'), city='Lahore', status='active'
        )

        self.listing2 = Listing.objects.create(
            book=self.book2, seller=self.profile1, condition='Good',
            price=Decimal('180.00'), city='Bahawalpur', status='active'
        )

    def test_ai_recommendations_endpoint(self):
        """Test GET /api/recommendations/ returns scored recommendations with AI match % and insight"""
        response = self.client.get(f'/api/recommendations/?user_id={self.profile1.id}')
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertTrue(data.get('success'))
        self.assertGreaterEqual(data.get('count'), 1)
        recs = data.get('recommendations')
        self.assertTrue(len(recs) > 0)
        first_rec = recs[0]
        self.assertIn('ai_match_percentage', first_rec)
        self.assertIn('ai_insight', first_rec)
        self.assertGreaterEqual(first_rec['ai_match_percentage'], 80)
        self.assertLessEqual(first_rec['ai_match_percentage'], 99)

    def test_ai_price_advisor_endpoint_get(self):
        """Test GET /api/price-advisor/ calculates resale price based on condition and retail price"""
        response = self.client.get('/api/price-advisor/', {
            'title': 'Software Engineering',
            'category': 'Software Engineering',
            'condition': 'Good',
            'original_price': '2000'
        })
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertTrue(data.get('success'))
        # 50% of 2000 = 1000
        self.assertEqual(data.get('suggested_price'), 1000)
        self.assertEqual(data.get('condition'), 'Good')
        self.assertIn('AI Suggested Price: Rs. 1000', data.get('insight'))

    def test_ai_price_advisor_endpoint_post(self):
        """Test POST /api/price-advisor/ with JSON payload"""
        response = self.client.post('/api/price-advisor/', {
            'title': 'Medical Physiology',
            'category': 'Medical & MBBS / BDS',
            'condition': 'Brand New',
            'original_price': '3000'
        }, content_type='application/json')
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertTrue(data.get('success'))
        # 80% of 3000 = 2400
        self.assertEqual(data.get('suggested_price'), 2400)
        self.assertEqual(data.get('discount_percentage'), 20)

    def test_ai_price_advisor_never_exceeds_user_mrp(self):
        """Test AI Smart Price Advisor caps suggested price below Original MRP even for low MRP books"""
        res_400 = self.client.get('/api/price-advisor/', {
            'category': 'Medical & MBBS / BDS',
            'condition': 'Brand New',
            'original_price': '400'
        })
        self.assertEqual(res_400.status_code, 200)
        self.assertEqual(res_400.json().get('suggested_price'), 320)

        res_50 = self.client.get('/api/price-advisor/', {
            'category': 'Engineering & IT',
            'condition': 'Good',
            'original_price': '50'
        })
        self.assertEqual(res_50.status_code, 200)
        suggested_50 = res_50.json().get('suggested_price')
        self.assertLessEqual(suggested_50, 50)
        self.assertGreater(suggested_50, 0)

    def test_homepage_branding(self):
        """Test homepage contains Bookzy AI branding and AI sections with no developer labels or admin links"""
        response = self.client.get('/')
        self.assertEqual(response.status_code, 200)
        content = response.content.decode('utf-8')
        self.assertIn('Bookzy AI', content)
        self.assertIn('Smart Book Marketplace & AI Reader Recommendations', content)
        self.assertIn('id="reader-onboarding-modal"', content)
        self.assertIn('id="ai-recommendations-section"', content)
        self.assertIn('id="free-books-section"', content)
        self.assertIn('id="ptb-textbooks-section"', content)
        self.assertIn('id="ai-price-advisor-card"', content)
        self.assertIn('id="apply-ai-price-btn"', content)
        # Verify developer labels removed and admin completely hidden from homepage
        self.assertNotIn('Live Beta', content)
        self.assertNotIn('href="/admin-panel/"', content)
        self.assertIn('id="free-books-section"', content)
        self.assertIn('🎁 Free Donated Books', content)

    def test_admin_panel_restricted_access_and_authentication(self):
        """Test /admin-panel/ security lock, unauthorized restriction, and staff login"""
        # Create staff admin user
        staff_admin = User.objects.create_user(
            username='staff_test', email='staff@bookzy.pk', password='securepassword123', is_staff=True
        )

        # 1. Unauthenticated visitor gets restricted login screen
        resp = self.client.get('/admin-panel/')
        self.assertEqual(resp.status_code, 200)
        body = resp.content.decode('utf-8')
        self.assertIn('Restricted Admin Access', body)
        self.assertIn('Unlock Admin Dashboard', body)
        self.assertNotIn('PostgreSQL 18 Connected', body)
        self.assertNotIn('Phase 4 Complete System', body)

        # 2. Non-staff user attempt gets rejected with 401
        fail_resp = self.client.post('/admin-panel/', {
            'username': 'student_bwp',
            'password': 'password123'
        })
        self.assertEqual(fail_resp.status_code, 401)
        fail_body = fail_resp.content.decode('utf-8')
        self.assertIn('Invalid administrator credentials or unauthorized account', fail_body)

        # 3. Staff user authenticates successfully
        success_resp = self.client.post('/admin-panel/', {
            'username': 'staff_test',
            'password': 'securepassword123'
        })
        self.assertEqual(success_resp.status_code, 200)
        success_body = success_resp.content.decode('utf-8')
        self.assertIn('System Online', success_body)
        self.assertIn('Central Operations Hub', success_body)
        self.assertIn('Lock Admin', success_body)

        # 4. Logout action resets admin session
        logout_resp = self.client.get('/admin-panel/?action=logout')
        self.assertEqual(logout_resp.status_code, 302)
        follow_resp = self.client.get('/admin-panel/')
        self.assertIn('Restricted Admin Access', follow_resp.content.decode('utf-8'))

    def test_age_and_free_book_ai_recommendations(self):
        """Test multi-factor AI recommender prioritizes free books and matches age groups"""
        # Create a free book
        free_book, _ = Book.objects.get_or_create(
            isbn='9789690099881',
            defaults={
                'title': 'Primary Math Class 3 (Free Donation)', 'author': 'PTB',
                'category': 'Punjab Textbooks (Primary to FSc)', 'education_board': 'Punjab Board',
                'grade_class': 'Class 3 (Primary)', 'target_age_group': 'kids',
                'original_retail_price': Decimal('250.00')
            }
        )
        Listing.objects.create(
            book=free_book, seller=self.profile2, condition='Good',
            price=Decimal('0.00'), is_free=True, target_age_group='kids',
            city='Lahore', status='active'
        )

        response = self.client.get('/api/recommendations/?age_group=kids&city=Lahore')
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertTrue(data.get('success'))
        recs = data.get('recommendations')
        self.assertTrue(len(recs) > 0)
        # Top item should be free donation
        self.assertTrue(recs[0]['is_free'] or float(recs[0]['price']) == 0)
        self.assertEqual(recs[0]['ai_badge'], '🎁 FREE Donation')

    def test_update_reader_preferences_endpoint(self):
        """Test POST /api/user/preferences/ updates reader profile"""
        response = self.client.post('/api/user/preferences/', {
            'user_id': self.profile1.id,
            'full_name': 'Bilal Ahmed Khan',
            'age_group': 'young_adult',
            'city': 'Bahawalpur',
            'interests': ['novels', 'history', 'free_only']
        }, content_type='application/json')
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertTrue(data.get('success'))
        self.assertEqual(data['profile']['age_group'], 'young_adult')
        self.profile1.refresh_from_db()
        self.assertEqual(self.profile1.age_group, 'young_adult')


class AuthPersistenceAndPhoneNormalizationTests(TestCase):
    def setUp(self):
        self.client = Client()

    def test_register_logout_signin_phone_normalization_and_30_day_session(self):
        """
        End-to-end test:
        Register with '+92 300 1234567' -> Duplicate Register returns clear sign-in prompt ->
        Logout -> Sign In with '03001234567' -> Verify request.user.is_authenticated is True
        and session expiry is 30 days.
        """
        from django.conf import settings
        from bazaar.models import normalize_pk_phone

        self.assertEqual(settings.SESSION_ENGINE, 'django.contrib.sessions.backends.db')
        self.assertEqual(settings.SESSION_COOKIE_AGE, 60 * 60 * 24 * 30)
        self.assertTrue(settings.SESSION_SAVE_EVERY_REQUEST)
        self.assertFalse(settings.SESSION_EXPIRE_AT_BROWSER_CLOSE)
        self.assertEqual(settings.SESSION_COOKIE_SAMESITE, 'Lax')

        self.assertEqual(normalize_pk_phone('+92 300 1234567'), '03001234567')
        self.assertEqual(normalize_pk_phone('0092-300-1234567'), '03001234567')
        self.assertEqual(normalize_pk_phone('923001234567'), '03001234567')

        # 1. Register with '+92 300 1234567'
        reg_res = self.client.post('/api/auth/register/', {
            'full_name': 'Ayesha Noor',
            'phone_number': '+92 300 1234567',
            'city': 'Lahore',
            'password': 'password123',
        }, content_type='application/json')
        self.assertEqual(reg_res.status_code, 201)
        reg_data = reg_res.json()
        self.assertEqual(reg_data['phone'], '03001234567')
        self.assertTrue(UserProfile.objects.filter(phone_number='03001234567').exists())
        self.assertGreaterEqual(self.client.session.get_expiry_age(), 60 * 60 * 24 * 30 - 10)

        # 2. Duplicate registration with different format returns clear Sign In redirect message
        dup_res = self.client.post('/api/auth/register/', {
            'full_name': 'Ayesha Noor',
            'phone_number': '0300-1234567',
            'city': 'Lahore',
            'password': 'password123',
        }, content_type='application/json')
        self.assertEqual(dup_res.status_code, 400)
        dup_data = dup_res.json()
        self.assertTrue(dup_data.get('already_registered'))
        self.assertEqual(
            dup_data.get('error'),
            'This phone number is already registered. Please sign in below.'
        )

        # 3. Logout
        logout_res = self.client.post('/api/auth/logout/', content_type='application/json')
        self.assertEqual(logout_res.status_code, 200)
        home_after_logout = self.client.get('/')
        self.assertFalse(home_after_logout.wsgi_request.user.is_authenticated)

        # 4. Sign In with canonical '03001234567'
        login_res = self.client.post('/api/auth/login/', {
            'phone_or_username': '03001234567',
            'password': 'password123',
        }, content_type='application/json')
        self.assertEqual(login_res.status_code, 200)

        # 5. Verify request.user.is_authenticated is True and session expiry is 30 days
        home_after_login = self.client.get('/')
        self.assertEqual(home_after_login.status_code, 200)
        self.assertTrue(home_after_login.wsgi_request.user.is_authenticated)
        self.assertIn('csrftoken', home_after_login.cookies)

        expiry_age = self.client.session.get_expiry_age()
        self.assertGreaterEqual(expiry_age, 60 * 60 * 24 * 30 - 10)
        self.assertLessEqual(expiry_age, 60 * 60 * 24 * 30)

    def test_compliance_pages_and_privacy_alias(self):
        """Verify /privacy/, /privacy-policy/, /terms/, and /contact/ all return HTTP 200"""
        for path in ['/privacy/', '/privacy-policy/', '/terms/', '/contact/', '/about/', '/refund-policy/']:
            res = self.client.get(path)
            self.assertEqual(res.status_code, 200, f"Expected 200 for {path}, got {res.status_code}")

    def test_typo_tolerant_and_partial_book_search(self):
        """Verify newly published books, partial words, multi-word queries, and SequenceMatcher fuzzy typos all work"""
        user = User.objects.create_user(username='search_seller', password='password123')
        seller = UserProfile.objects.create(
            user=user,
            full_name='Search Seller',
            phone_number='03119876543',
            city='Multan'
        )
        book = Book.objects.create(
            isbn='LOCAL-WEB-9991',
            title='web engineeeirng mcqs',
            author='Tariq Mahmood',
            category='Engineering & IT',
            education_board='Higher Education / University',
            grade_class='Bachelor / BS / Undergrad',
            subject='Web Engineering',
            original_retail_price=Decimal('500.00'),
        )
        listing = Listing.objects.create(
            book=book,
            seller=seller,
            condition='Good',
            price=Decimal('250.00'),
            city='Multan',
            status='active'
        )

        for query in ['web', 'mcqs', 'web engineering mcqs']:
            res = self.client.get('/api/listings/', {'search': query})
            self.assertEqual(res.status_code, 200)
            results = res.json()
            returned_ids = [item['id'] for item in results]
            self.assertIn(listing.id, returned_ids, f"Expected listing {listing.id} for query '{query}'")

        # Verify reverse typo query against clean title
        clean_book = Book.objects.create(
            isbn='LOCAL-WEB-9992',
            title='Web Engineering Notes',
            author='Bilal Khan',
            category='Engineering & IT',
            education_board='Higher Education / University',
            grade_class='Bachelor / BS / Undergrad',
            subject='Software',
            original_retail_price=Decimal('400.00'),
        )
        clean_listing = Listing.objects.create(
            book=clean_book,
            seller=seller,
            condition='Good',
            price=Decimal('200.00'),
            city='Multan',
            status='active'
        )
        res_typo = self.client.get('/api/listings/', {'search': 'web engineeeirng mcqs'})
        self.assertEqual(res_typo.status_code, 200)
        typo_ids = [item['id'] for item in res_typo.json()]
        self.assertIn(listing.id, typo_ids)
        self.assertIn(clean_listing.id, typo_ids)
        # Exact 3-token match ("web engineeeirng mcqs") must rank ahead of 2-token partial match
        self.assertLess(typo_ids.index(listing.id), typo_ids.index(clean_listing.id))

    def test_unified_barcode_scanner_and_cache_busting(self):
        """Verify unified Scan ISBN -> Sell/Donate scanner UI, Html5Qrcode, versioned app.js, and SW v2"""
        res = self.client.get('/')
        self.assertEqual(res.status_code, 200)
        html = res.content.decode('utf-8')
        self.assertIn('html5-qrcode', html)
        self.assertIn('/static/js/app.js?v=20261207', html)
        self.assertIn('id="sell-scan-barcode-btn"', html)
        self.assertIn('id="sell-barcode-file-input"', html)
        self.assertIn('id="sell-barcode-scanner-box"', html)
        self.assertIn('id="sell-isbn-autofill-btn"', html)
        self.assertIn('id="sell-is-free-toggle"', html)
        self.assertIn('id="sell-isbn-price-compare-container"', html)

        sw_res = self.client.get('/sw.js')
        self.assertEqual(sw_res.status_code, 200)
        self.assertIn('bookzy-pwa-v2', sw_res.content.decode('utf-8'))



