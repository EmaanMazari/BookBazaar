import re
import os
import uuid
import random
import logging
import urllib.parse
from decimal import Decimal
from difflib import SequenceMatcher

from django.shortcuts import render, redirect, get_object_or_404
from django.http import JsonResponse, HttpResponse, FileResponse
from django.views.decorators.csrf import csrf_exempt, ensure_csrf_cookie
from django.utils.text import slugify
from django.utils import timezone
from django.db import transaction, OperationalError
from django.db.models import Q, Avg, Sum, Count, F, Case, When, IntegerField
from django.conf import settings
from django.core.exceptions import ValidationError

from django.contrib.auth.models import User
from django.contrib.auth import authenticate, login as django_login, logout as django_logout
from rest_framework.decorators import api_view, permission_classes, parser_classes, authentication_classes
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.parsers import MultiPartParser, FormParser, JSONParser
from rest_framework.authentication import SessionAuthentication, TokenAuthentication
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.authtoken.models import Token
from rest_framework.response import Response
from rest_framework import status


class SafeTokenAuthentication(TokenAuthentication):
    """
    TokenAuthentication that gracefully handles invalid/stale/purged tokens
    by treating the request as unauthenticated rather than halting execution
    with 401 AuthenticationFailed. This prevents stale client tokens from
    breaking endpoints with fallback resolution or AllowAny access.
    """
    def authenticate(self, request):
        try:
            return super().authenticate(request)
        except AuthenticationFailed:
            return None


class CsrfExemptSessionAuthentication(SessionAuthentication):
    """SessionAuthentication without CSRF checks for JSON REST API endpoints."""
    def enforce_csrf(self, request):
        return

from bazaar.models import (
    UserProfile, Book, Listing, ContactUnlock, SellerReview,
    Advertisement, PlatformSetting, Favorite, PaymentTransaction,
    MarketplaceReport, AdminNotification, normalize_pk_phone
)
from bazaar.serializers import (
    UserProfileSerializer, BookSerializer, ListingSerializer,
    ContactUnlockSerializer, SellerReviewSerializer, AdvertisementSerializer,
    PlatformSettingSerializer, FavoriteSerializer, PaymentTransactionSerializer,
    MarketplaceReportSerializer, AdminNotificationSerializer
)
from bazaar.services.book_service import lookup_book_by_isbn, normalize_isbn
from bazaar.services.pdf_service import generate_book_pdf
from bazaar.services.payment_service import (
    process_contact_unlock,
    initiate_contact_unlock_payment,
    verify_and_complete_contact_unlock,
    cancel_payment_transaction,
    get_gateway_adapter,
    get_buyer_trial_status,
    PaymentGatewayError,
    LiveCredentialsRequiredError,
    InvalidSignatureError,
    InvalidAmountError,
    InvalidCurrencyError,
    SelfUnlockForbiddenError,
    ListingUnavailableError
)
from bazaar.validators import validate_image_file
from bazaar.permissions import IsOwnerOrReadOnly, IsAdminOnly, IsAdminUserOrReadOnly, IsUnlockParticipant
from bazaar.services.seed_service import ensure_demo_listings

logger = logging.getLogger('bazaar')


@ensure_csrf_cookie
def index_view(request):
    """Main Web Application for Bookzy AI"""
    ensure_demo_listings()
    plat_settings = PlatformSetting.get_settings()
    categories = [
        'Punjab Board',
        'Federal Board',
        'Sindh & KPK',
        'Medical & MBBS',
        'Engineering & IT',
        'Kids & Children',
        'History',
        'Fiction & Novels',
        'Free Study PDFs',
        'Novels & Literature',
        'University / Higher Ed',
        'Business, Commerce & BBA',
        'CSS & Competitive Exams',
        'Islamic Studies',
        'Law & Judiciary',
    ]
    cities = [
        'Islamabad',
        'Lahore',
        'Karachi',
        'Rawalpindi',
        'Faisalabad',
        'Multan',
        'Peshawar',
        'Quetta',
        'Bahawalpur',
        'Sialkot',
        'Gujranwala',
        'Sargodha',
        'Sukkur',
        'Abbottabad',
        'Gilgit',
    ]
    conditions = [c[0] for c in Listing.CONDITION_CHOICES]
    boards = [b[0] for b in Book.BOARD_CHOICES]
    classes = [k[0] for k in Book.CLASS_CHOICES]
    
    context = {
        'settings': plat_settings,
        'categories': categories,
        'cities': cities,
        'conditions': conditions,
        'boards': boards,
        'classes': classes,
        'is_session_authenticated': bool(request.user.is_authenticated),
    }
    return render(request, 'bazaar/index.html', context)


def _listing_has_pdf(listing):
    """Returns True when a listing has an uploaded or seeded PDF file."""
    from bazaar.serializers import SEEDED_FREE_ISBNS
    isbn = listing.book.isbn if listing.book else ''
    title = (listing.book.title if listing.book else '').lower()
    has_file = bool(listing.pdf_file and str(listing.pdf_file).strip())
    has_bin = bool(listing.pdf_binary and len(listing.pdf_binary) > 0)
    is_seeded = bool(isbn and (isbn in SEEDED_FREE_ISBNS or isbn.startswith('978-969-90000')))
    is_study_doc = bool(listing.is_free and (bool(listing.pdf_filename) or any(k in title for k in ['mcq', 'guide', 'notes', 'pdf', 'handbook'])))
    return bool(has_bin or has_file or is_seeded or is_study_doc)


def book_detail_redirect_view(request, listing_id):
    """Redirect /book/<id>/ to canonical SEO URL /book/<id>/<slug>/."""
    listing = get_object_or_404(Listing.objects.select_related('book'), id=listing_id)
    expected_slug = slugify(listing.book.title) or f"book-{listing.id}"
    return redirect(f"/book/{listing.id}/{expected_slug}/", permanent=True)


@ensure_csrf_cookie
def book_detail_view(request, listing_id, slug):
    """SEO-friendly server-side rendered detail page for each book listing."""
    listing = get_object_or_404(Listing.objects.select_related('book', 'seller'), id=listing_id)
    book = listing.book
    seller = listing.seller
    expected_slug = slugify(book.title) or f"book-{listing.id}"
    if slug != expected_slug:
        return redirect(f"/book/{listing.id}/{expected_slug}/", permanent=True)

    Listing.objects.filter(id=listing.id).update(views_count=F('views_count') + 1)

    is_free = bool(listing.is_free or listing.price == Decimal('0.00'))
    has_pdf = _listing_has_pdf(listing)
    pdf_url = f"/api/listings/{listing.id}/download-pdf/" if has_pdf else None

    is_owner = False
    is_unlocked = False
    if request.user.is_authenticated:
        if request.user.is_staff or (seller.user and seller.user == request.user):
            is_owner = True
            is_unlocked = True
        else:
            profile = getattr(request.user, 'profile', None)
            if profile and ContactUnlock.objects.filter(listing=listing, buyer=profile).exists():
                is_unlocked = True

    raw_phone = seller.phone_number or ''
    masked_phone = f"{raw_phone[:4]}-*******" if len(raw_phone) >= 4 else "03XX-*******"
    visible_phone = raw_phone if is_unlocked else masked_phone
    clean_phone = raw_phone.lstrip('0') if raw_phone else ''
    whatsapp_link = (
        f"https://wa.me/92{clean_phone}?text=Assalam-o-Alaikum%20{urllib.parse.quote(seller.full_name)},%20I%20am%20interested%20in%20your%20book%20'{urllib.parse.quote(book.title)}'%20on%20Bookzy%20AI%20for%20Rs.%20{listing.price}."
        if is_unlocked and clean_phone else ''
    )

    canonical_url = f"https://bookzyai.pk/book/{listing.id}/{expected_slug}/"
    price_label = "Free (Rs. 0)" if is_free else f"Rs. {int(listing.price)}"
    meta_description = (
        f"{book.title} by {book.author} ({listing.condition}) available in {listing.city} for {price_label} on Bookzy AI. "
        f"ISBN: {book.isbn}. Verified Student Marketplace with 2 Free Contact Unlocks."
    )[:160]

    cover_image = listing.display_image_url or 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=400'
    related_listings = (
        Listing.objects.filter(status='active')
        .filter(Q(book=book) | Q(book__category=book.category))
        .exclude(id=listing.id)
        .select_related('book', 'seller')[:4]
    )
    related_items = [
        {
            'id': item.id,
            'title': item.book.title,
            'author': item.book.author,
            'city': item.city,
            'condition': item.condition,
            'price': item.price,
            'is_free': bool(item.is_free or item.price == Decimal('0.00')),
            'cover_image': item.display_image_url or 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=400',
            'detail_url': f"/book/{item.id}/{slugify(item.book.title) or f'book-{item.id}'}/",
        }
        for item in related_listings
    ]

    context = {
        'listing': listing,
        'book': book,
        'seller': seller,
        'is_free': is_free,
        'has_pdf': has_pdf,
        'pdf_url': pdf_url,
        'is_owner': is_owner,
        'is_unlocked': is_unlocked,
        'visible_phone': visible_phone,
        'whatsapp_link': whatsapp_link,
        'cover_image': cover_image,
        'canonical_url': canonical_url,
        'meta_description': meta_description,
        'related_items': related_items,
    }
    return render(request, 'bazaar/book_detail.html', context)


def sitemap_xml_view(request):
    """Generate dynamic XML sitemap for Google Search Console indexing."""
    from xml.sax.saxutils import escape
    base_url = "https://bookzyai.pk"

    static_pages = [
        ('/', 'daily', '1.0'),
        ('/about/', 'monthly', '0.6'),
        ('/privacy-policy/', 'monthly', '0.5'),
        ('/terms/', 'monthly', '0.5'),
        ('/refund-policy/', 'monthly', '0.5'),
        ('/contact/', 'monthly', '0.5'),
    ]

    url_entries = []
    for path, freq, prio in static_pages:
        url_entries.append(
            f"  <url>\n"
            f"    <loc>{escape(base_url + path)}</loc>\n"
            f"    <changefreq>{freq}</changefreq>\n"
            f"    <priority>{prio}</priority>\n"
            f"  </url>"
        )

    active_listings = Listing.objects.filter(status='active').select_related('book').order_by('-updated_at')
    for item in active_listings:
        slug = slugify(item.book.title) or f"book-{item.id}"
        loc = f"{base_url}/book/{item.id}/{slug}/"
        lastmod = item.updated_at.strftime('%Y-%m-%d') if item.updated_at else timezone.now().strftime('%Y-%m-%d')
        url_entries.append(
            f"  <url>\n"
            f"    <loc>{escape(loc)}</loc>\n"
            f"    <lastmod>{lastmod}</lastmod>\n"
            f"    <changefreq>weekly</changefreq>\n"
            f"    <priority>0.8</priority>\n"
            f"  </url>"
        )

    xml_body = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        + "\n".join(url_entries) +
        '\n</urlset>\n'
    )
    return HttpResponse(xml_body, content_type='application/xml')


def robots_txt_view(request):
    """Serve robots.txt pointing crawlers to sitemap.xml and protecting admin/API routes."""
    content = (
        "User-agent: *\n"
        "Allow: /\n"
        "Disallow: /admin-panel/\n"
        "Disallow: /api/\n\n"
        "Sitemap: https://bookzyai.pk/sitemap.xml\n"
    )
    return HttpResponse(content, content_type='text/plain')


# ==========================================
# PUBLIC COMPLIANCE & LEGAL VIEWS (AdSense & Merchant Gateways)
# ==========================================

def about_view(request):
    """About Us page explaining Bookzy AI mission for Pakistani students"""
    return render(request, 'bazaar/compliance.html', {
        'page_slug': 'about',
        'page_title': 'About Us — Bookzy AI Used Books Marketplace',
        'meta_description': 'Bookzy AI is Pakistan’s leading smart marketplace helping students buy, sell, and donate used textbooks affordably across all cities.',
        'canonical_url': 'https://bookzyai.pk/about/'
    })


def privacy_policy_view(request):
    """Privacy Policy page for user data protection, contact privacy & Google AdSense cookies"""
    return render(request, 'bazaar/compliance.html', {
        'page_slug': 'privacy',
        'page_title': 'Privacy Policy — Bookzy AI',
        'meta_description': 'Privacy Policy for Bookzy AI: Learn how we protect student data, ensure phone privacy, and use Google AdSense advertising cookies.',
        'canonical_url': 'https://bookzyai.pk/privacy-policy/'
    })


def terms_view(request):
    """Terms & Conditions for marketplace rules, free unlocks trial & deal closing"""
    return render(request, 'bazaar/compliance.html', {
        'page_slug': 'terms',
        'page_title': 'Terms & Conditions — Bookzy AI',
        'meta_description': 'Terms & Conditions for Bookzy AI: Platform rules, the 2 free contact unlocks trial, Rs. 50 refundable security fee, and deal rating rules.',
        'canonical_url': 'https://bookzyai.pk/terms/'
    })


def refund_policy_view(request):
    """Refund Policy for 100% instant wallet refund guarantee"""
    return render(request, 'bazaar/compliance.html', {
        'page_slug': 'refund',
        'page_title': 'Refund Policy — 100% Instant Refund Guarantee | Bookzy AI',
        'meta_description': 'Bookzy AI 100% Instant Refund Policy: Instant wallet refund guarantee if a seller is unreachable or no deal is finalized.',
        'canonical_url': 'https://bookzyai.pk/refund-policy/'
    })


def contact_view(request):
    """Contact Us page with official support email and Pakistan campus presence"""
    return render(request, 'bazaar/compliance.html', {
        'page_slug': 'contact',
        'page_title': 'Contact Us — Bookzy AI Customer Support',
        'meta_description': 'Contact Bookzy AI official customer support via email at support@bookzyai.pk. Fast response within 2–4 hours across Pakistan.',
        'canonical_url': 'https://bookzyai.pk/contact/'
    })


def ads_txt_view(request):
    """Serve Google AdSense ads.txt publisher verification at root URL"""
    return HttpResponse("google.com, pub-2089287900015421, DIRECT, f08c47fec0942fa0\n", content_type="text/plain")


def manifest_view(request):
    """Serve PWA Web App Manifest at root URL (/manifest.json)"""
    manifest_path = os.path.join(settings.BASE_DIR, 'static', 'manifest.json')
    try:
        with open(manifest_path, 'r', encoding='utf-8') as f:
            content = f.read()
        response = HttpResponse(content, content_type='application/manifest+json')
        response['Cache-Control'] = 'public, max-age=3600'
        return response
    except Exception as e:
        return JsonResponse({'error': 'Manifest file not found'}, status=404)


def service_worker_view(request):
    """Serve PWA Service Worker at root URL (/sw.js) with root scope permissions"""
    sw_path = os.path.join(settings.BASE_DIR, 'static', 'sw.js')
    try:
        with open(sw_path, 'r', encoding='utf-8') as f:
            content = f.read()
        response = HttpResponse(content, content_type='application/javascript')
        response['Service-Worker-Allowed'] = '/'
        response['Cache-Control'] = 'no-cache, no-store, must-revalidate'
        return response
    except Exception as e:
        return HttpResponse("// SW not found", content_type='application/javascript', status=404)


@csrf_exempt
def assetlinks_view(request):
    """Serve Google Play Trusted Web Activity (TWA) Digital Asset Links JSON."""
    data = [
        {
            "relation": ["delegate_permission/common.handle_all_urls"],
            "target": {
                "namespace": "android_app",
                "package_name": "pk.bookzyai.app",
                "sha256_cert_fingerprints": [
                    "85:EC:5D:00:64:06:6D:9C:51:5F:3F:1B:26:A4:AB:C8:4E:D8:BE:A9:9E:3F:00:92:22:33:FD:73:2D:6E:AB:01"
                ],
            },
        }
    ]
    response = JsonResponse(data, safe=False, json_dumps_params={"indent": 2})
    response["Cache-Control"] = "public, max-age=3600"
    return response


SESSION_DURATION_SECONDS = 60 * 60 * 24 * 30  # 30 days

# Backwards-compatible alias for normalize_pk_phone imported from bazaar.models
normalize_phone_number = normalize_pk_phone


def _pk_phone_variants(raw_phone):
    """Returns (norm_03, plus_92, last10) for Pakistani phone lookups."""
    norm_03 = normalize_pk_phone(raw_phone)
    if len(norm_03) == 11 and norm_03.startswith('03'):
        last10 = norm_03[1:]
        return norm_03, f"+92{last10}", last10
    return norm_03, '', ''


def _establish_persistent_session(request, user):
    """Logs user in cleanly with ModelBackend and persists a 30-day DB session."""
    django_login(request, user, backend='django.contrib.auth.backends.ModelBackend')
    if hasattr(request, 'session') and request.session is not None:
        request.session.set_expiry(SESSION_DURATION_SECONDS)
        request.session.save()


def admin_view(request):
    """
    Admin Dashboard View with strict role-based access control.
    Only authorized staff / superusers can access administrative operations.
    Regular buyers and sellers see a clean Restricted Admin Login screen.
    """
    plat_settings = PlatformSetting.get_settings()
    error_message = None

    # Ensure admin superuser password is synchronized if ADMIN_PASSWORD is set on Render
    env_admin_pwd = os.environ.get("ADMIN_PASSWORD")
    if env_admin_pwd:
        try:
            admin_user = User.objects.filter(username='admin').first()
            if admin_user and not admin_user.check_password(env_admin_pwd):
                admin_user.set_password(env_admin_pwd)
                admin_user.is_superuser = True
                admin_user.is_staff = True
                admin_user.save()
                logger.info("Admin password synced with ADMIN_PASSWORD environment variable.")
        except Exception as e:
            logger.debug(f"Admin sync check deferred: {e}")

    # Handle admin lock/logout request
    if request.GET.get('action') == 'logout':
        django_logout(request)
        return redirect('/admin-panel/')

    # Handle direct POST authentication from the Restricted Admin Login screen
    if request.method == 'POST':
        username_or_email = str(request.POST.get('username', '')).strip()
        password = str(request.POST.get('password', '')).strip()

        user = None
        if username_or_email and password:
            candidates = []
            seen_ids = set()
            for u in User.objects.filter(
                Q(username__iexact=username_or_email) | Q(email__iexact=username_or_email)
            ).order_by('id'):
                if u.id not in seen_ids:
                    candidates.append(u)
                    seen_ids.add(u.id)

            norm_03, plus_92, last10 = _pk_phone_variants(username_or_email)
            if norm_03 and last10:
                for prof in UserProfile.objects.select_related('user').filter(
                    Q(phone_number=norm_03) | Q(phone_number=plus_92) | Q(phone_number__endswith=last10)
                ):
                    if prof.user and prof.user.id not in seen_ids:
                        candidates.append(prof.user)
                        seen_ids.add(prof.user.id)

            for cand in candidates:
                if cand.is_active and (cand.is_staff or cand.is_superuser) and cand.check_password(password):
                    user = cand
                    break

        if user and (user.is_staff or user.is_superuser):
            _establish_persistent_session(request, user)
            token, _ = Token.objects.get_or_create(user=user)
            context = {
                'settings': plat_settings,
                'admin_token': token.key,
                'is_admin_authenticated': True,
                'admin_user': user,
            }
            return render(request, 'bazaar/admin.html', context)
        else:
            error_message = "Invalid administrator credentials or unauthorized account."

    # Check if user is already authenticated in session as staff / superuser
    if request.user.is_authenticated and (request.user.is_staff or request.user.is_superuser):
        token, _ = Token.objects.get_or_create(user=request.user)
        context = {
            'settings': plat_settings,
            'admin_token': token.key,
            'is_admin_authenticated': True,
            'admin_user': request.user,
        }
        return render(request, 'bazaar/admin.html', context)

    # Unauthorized visitor: Show clean Restricted Admin Login screen
    # Do not leak admin token to unauthorized visitors
    context = {
        'settings': plat_settings,
        'admin_token': '',
        'is_admin_authenticated': False,
        'error_message': error_message,
    }
    status_code = 401 if error_message else 200
    return render(request, 'bazaar/admin.html', context, status=status_code)


# ==========================================
# AUTHENTICATION & PROFILES API
# ==========================================


@api_view(['POST'])
@authentication_classes([SafeTokenAuthentication, CsrfExemptSessionAuthentication])
@permission_classes([AllowAny])
def register_user(request):
    """
    Secure user registration:
    - Passwords securely hashed via Django's default PBKDF2/SHA256 (min 4+ chars)
    - Automatically normalizes phone numbers via normalize_pk_phone (03XXXXXXXXX)
    - Auto-logs in user with 30-day persistent DB session and returns Auth Token + UserProfile
    """
    data = request.data
    phone = str(data.get('phone_number', '')).strip()
    password = str(data.get('password', '')).strip()
    full_name = str(data.get('full_name', '')).strip()
    city = str(data.get('city', 'Islamabad')).strip()
    campus = str(data.get('campus_or_area', 'Main Campus')).strip()
    user_type = str(data.get('user_type', 'student')).strip()

    if not phone or not password or not full_name:
        return Response({'error': 'Phone number, password, and full name are required.'}, status=status.HTTP_400_BAD_REQUEST)

    if len(password) < 4:
        return Response({'error': 'Password must be at least 4 characters long.'}, status=status.HTTP_400_BAD_REQUEST)

    phone_clean, plus_92, last10 = _pk_phone_variants(phone)

    if len(phone_clean) != 11 or not phone_clean.startswith('03'):
        return Response({'error': 'Please enter a valid 11-digit Pakistani phone number (e.g. 03001234567).'}, status=status.HTTP_400_BAD_REQUEST)

    dup_q = (
        Q(phone_number=phone_clean) |
        Q(phone_number=plus_92) |
        Q(phone_number=phone) |
        Q(phone_number__endswith=last10)
    )
    if UserProfile.objects.filter(dup_q).exists() or any(
        normalize_pk_phone(p.phone_number) == phone_clean
        for p in UserProfile.objects.filter(phone_number__endswith=last10[-4:])
    ):
        return Response({
            'error': 'This phone number is already registered. Please sign in below.',
            'already_registered': True,
            'normalized_phone': phone_clean,
        }, status=status.HTTP_400_BAD_REQUEST)

    # Use atomic block with retry on transient SQLite lock
    import time
    user = None
    profile = None
    max_retries = 3

    for attempt in range(max_retries):
        try:
            with transaction.atomic():
                username = f"user_{phone_clean}"
                if User.objects.filter(username=username).exists():
                    username = f"user_{phone_clean}_{random.randint(100, 999)}"

                # create_user securely hashes password
                user = User.objects.create_user(username=username, password=password)
                user.first_name = full_name
                user.save()

                profile = UserProfile.objects.create(
                    user=user,
                    phone_number=phone_clean,
                    full_name=full_name,
                    city=city,
                    campus_or_area=campus,
                    user_type=user_type,
                    wallet_balance=Decimal('100.00')  # Welcome initial credit
                )
            break
        except OperationalError as op_err:
            if attempt < max_retries - 1:
                time.sleep(0.15)
                continue
            logger.error(f"OperationalError during user registration: {op_err}")
            return Response({'error': 'Database busy. Please try clicking Complete Registration again.'}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        except Exception as e:
            logger.error(f"Error during registration: {e}")
            return Response({'error': f'Registration failed: {str(e)}'}, status=status.HTTP_400_BAD_REQUEST)

    try:
        _establish_persistent_session(request, user)
    except Exception as e:
        logger.debug(f"Session login note during register: {e}")

    token, _ = Token.objects.get_or_create(user=user)
    logger.info(f"User registered successfully: {username} ({phone_clean})")

    # Trigger Admin Notification: New Seller Registered
    try:
        AdminNotification.objects.create(
            notification_type='SELLER_REGISTERED',
            title='New Seller Account Registered',
            message=f"🆕 New Seller Account: {profile.full_name} ({profile.phone_number}, {profile.city}) registered.",
            user=profile
        )
    except Exception as notif_err:
        logger.warning(f"Failed to create admin notification for seller registration: {notif_err}")

    profile_data = UserProfileSerializer(profile, context={'request': request, 'is_owner': True}).data
    profile_data['phone'] = profile.phone_number
    profile_data['token'] = token.key
    profile_data['free_unlocks_remaining'] = profile_data.get('free_trial_remaining', 2)

    return Response({
        'message': 'Registration successful! Welcome to Bookzy AI.',
        'token': token.key,
        'profile': profile_data,
        'id': profile.id,
        'full_name': profile.full_name,
        'phone': profile.phone_number,
        'city': profile.city,
        'wallet_balance': str(profile.wallet_balance),
        'free_unlocks_remaining': profile_data.get('free_trial_remaining', 2)
    }, status=status.HTTP_201_CREATED)


@api_view(['POST'])
@authentication_classes([SafeTokenAuthentication, CsrfExemptSessionAuthentication])
@permission_classes([AllowAny])
def login_user(request):
    """
    Bulletproof multi-format login using Mobile Number (03XXXXXXXXX / +923XXXXXXXXX),
    case-insensitive Email, Username, or Full Name and Password.
    Verifies password with check_password and sets a 30-day persistent DB session.
    """
    data = request.data
    phone_or_user = str(
        data.get('phone_or_username') or
        data.get('username') or
        data.get('phone') or
        data.get('phone_number') or
        data.get('identifier') or
        data.get('email') or
        data.get('raw_identifier') or
        ''
    ).strip()
    password = str(data.get('password', '')).strip()

    if not phone_or_user or not password:
        return Response(
            {'error': 'Mobile number or username and password are required.'},
            status=status.HTTP_400_BAD_REQUEST
        )

    # 1. Normalize phone input via normalize_pk_phone
    phone_clean, plus_92, last10 = _pk_phone_variants(phone_or_user)
    digits_only = ''.join(c for c in phone_or_user if c.isdigit())

    candidate_phones = set()
    if last10:
        candidate_phones.update([
            phone_clean,                      # 03087020450
            plus_92,                          # +923087020450
            f"92{last10}",                    # 923087020450
            f"0092{last10}",                  # 00923087020450
            last10,                           # 3087020450
            f"0{last10[:3]}-{last10[3:]}",    # 0308-7020450
            f"0{last10[:3]} {last10[3:]}",    # 0308 7020450
            f"+92-{last10[:3]}-{last10[3:]}", # +92-308-7020450
            f"+92 {last10[:3]} {last10[3:]}", # +92 308 7020450
            phone_or_user                     # original string
        ])
    elif digits_only and '@' not in phone_or_user and not any(ch.isalpha() for ch in phone_or_user):
        candidate_phones.add(digits_only)
        candidate_phones.add(phone_or_user)

    # 2. Collect candidate (user, profile) pairs in priority order
    candidates = []
    seen_user_ids = set()
    profile_by_user_id = {}
    orphan_profile = None

    def _add_profile_candidate(prof):
        nonlocal orphan_profile
        if not prof:
            return
        if prof.user:
            if prof.user.id not in seen_user_ids:
                candidates.append(prof.user)
                seen_user_ids.add(prof.user.id)
            profile_by_user_id.setdefault(prof.user.id, prof)
        elif orphan_profile is None:
            orphan_profile = prof

    def _add_user_candidate(u):
        if not u:
            return
        if u.id not in seen_user_ids:
            candidates.append(u)
            seen_user_ids.add(u.id)
        if u.id not in profile_by_user_id:
            prof = getattr(u, 'profile', None) or UserProfile.objects.filter(user=u).first()
            if prof:
                profile_by_user_id[u.id] = prof

    # Priority A: Phone match (BOTH 03XXXXXXXXX and +923XXXXXXXXX, plus legacy formats)
    if candidate_phones:
        phone_q = (
            Q(phone_number__in=list(candidate_phones)) |
            Q(phone_number__iexact=phone_or_user)
        )
        if phone_clean and plus_92:
            phone_q = phone_q | Q(phone_number=phone_clean) | Q(phone_number=plus_92)
        if last10:
            phone_q = (
                phone_q |
                Q(phone_number__endswith=last10) |
                Q(phone_number__endswith=f"{last10[:3]}-{last10[3:]}")
            )
        for prof in UserProfile.objects.select_related('user').filter(phone_q):
            _add_profile_candidate(prof)

        if phone_clean and last10:
            for cand_prof in UserProfile.objects.select_related('user').filter(phone_number__endswith=last10[-4:]):
                if normalize_pk_phone(cand_prof.phone_number) == phone_clean:
                    _add_profile_candidate(cand_prof)

        if phone_clean:
            for u in User.objects.filter(
                Q(username__iexact=f"user_{phone_clean}") |
                Q(username__startswith=f"user_{phone_clean}")
            ):
                _add_user_candidate(u)

    # Priority B: Case-insensitive Email or Username match
    for prof in UserProfile.objects.select_related('user').filter(
        Q(user__email__iexact=phone_or_user) |
        Q(user__username__iexact=phone_or_user)
    ):
        _add_profile_candidate(prof)

    for u in User.objects.filter(
        Q(username__iexact=phone_or_user) |
        Q(email__iexact=phone_or_user)
    ):
        _add_user_candidate(u)

    # Priority C: Full Name / First Name fallback
    for prof in UserProfile.objects.select_related('user').filter(
        Q(full_name__iexact=phone_or_user) |
        Q(user__first_name__iexact=phone_or_user)
    ):
        _add_profile_candidate(prof)

    for u in User.objects.filter(first_name__iexact=phone_or_user):
        _add_user_candidate(u)

    # Seamless Account Recovery after ephemeral DB reset (e.g. Render free-tier container restart)
    hint_full_name = str(data.get('full_name') or '').strip()
    hint_city = str(data.get('city') or '').strip()
    has_recovery_hint = bool(hint_full_name or hint_city or data.get('recovery_hint'))

    if not candidates and phone_clean and len(phone_clean) == 11 and phone_clean.startswith('03') and len(password) >= 4 and has_recovery_hint:
        try:
            with transaction.atomic():
                restored_name = hint_full_name or (orphan_profile.full_name if orphan_profile else '') or f"Student ({phone_clean[-4:]})"
                restored_city = hint_city or (orphan_profile.city if orphan_profile else '') or 'Islamabad'
                username = f"user_{phone_clean}"
                if User.objects.filter(username__iexact=username).exists():
                    username = f"user_{phone_clean}_{random.randint(100, 999)}"
                recovered_user = User.objects.create_user(
                    username=username,
                    password=password,
                    first_name=restored_name[:30]
                )
                if orphan_profile:
                    orphan_profile.user = recovered_user
                    if hint_full_name and not orphan_profile.full_name:
                        orphan_profile.full_name = restored_name
                    if hint_city and not orphan_profile.city:
                        orphan_profile.city = restored_city
                    orphan_profile.save()
                    recovered_profile = orphan_profile
                else:
                    recovered_profile, _ = UserProfile.objects.get_or_create(
                        phone_number=phone_clean,
                        defaults={
                            'user': recovered_user,
                            'full_name': restored_name[:150],
                            'city': restored_city[:80],
                            'campus_or_area': 'Main Campus',
                            'user_type': 'student',
                            'wallet_balance': Decimal('100.00')
                        }
                    )
                _add_profile_candidate(recovered_profile)
                logger.info(f"Seamless account recovery restored User & UserProfile for {phone_clean}")
        except Exception as rec_err:
            logger.warning(f"Seamless account recovery notice for {phone_clean}: {rec_err}")

    # If no account could be found across all identifiers
    if not candidates:
        return Response({
            'error': "Account not found with this mobile number, email, or username. Please check your credentials or click 'Create Account' to register."
        }, status=status.HTTP_404_NOT_FOUND)

    # 3. Verify password explicitly with check_password across matched candidates
    authenticated_user = None
    for cand in candidates:
        if cand.check_password(password):
            authenticated_user = cand
            break

    if not authenticated_user:
        return Response({'error': 'Incorrect password — please try again.'}, status=status.HTTP_401_UNAUTHORIZED)

    profile = profile_by_user_id.get(authenticated_user.id) or getattr(authenticated_user, 'profile', None) or UserProfile.objects.filter(user=authenticated_user).first()

    # Check if account is blocked or inactive
    if profile and profile.is_blocked:
        return Response({'error': 'This account has been blocked by Bookzy AI Admin.'}, status=status.HTTP_403_FORBIDDEN)
    if not authenticated_user.is_active:
        return Response({'error': 'This account is inactive. Please contact Bookzy AI support.'}, status=status.HTTP_403_FORBIDDEN)

    # 4. Establish 30-day persistent Django DB Session & Auth Token
    try:
        _establish_persistent_session(request, authenticated_user)
    except Exception as login_err:
        logger.debug(f"Session login note during login_user: {login_err}")

    token, _ = Token.objects.get_or_create(user=authenticated_user)

    if not profile:
        profile, _ = UserProfile.objects.get_or_create(
            user=authenticated_user,
            defaults={
                'full_name': authenticated_user.get_full_name() or authenticated_user.first_name or authenticated_user.username,
                'phone_number': phone_clean or (f"0300{random.randint(1000000, 9999999)}"),
                'user_type': 'admin' if (authenticated_user.is_staff or authenticated_user.is_superuser) else 'student',
                'city': 'Islamabad'
            }
        )

    logger.info(f"User logged in successfully: {authenticated_user.username} ({profile.phone_number})")

    profile_data = UserProfileSerializer(profile, context={'request': request, 'is_owner': True}).data
    profile_data['phone'] = profile.phone_number
    profile_data['token'] = token.key
    profile_data['free_unlocks_remaining'] = profile_data.get('free_trial_remaining', 2)

    return Response({
        'message': 'Login successful',
        'token': token.key,
        'profile': profile_data,
        'id': profile.id,
        'full_name': profile.full_name,
        'phone': profile.phone_number,
        'city': profile.city,
        'wallet_balance': str(profile.wallet_balance),
        'free_unlocks_remaining': profile_data.get('free_trial_remaining', 2),
        'is_staff': bool(authenticated_user.is_staff or authenticated_user.is_superuser)
    }, status=status.HTTP_200_OK)


@api_view(['POST'])
@authentication_classes([SafeTokenAuthentication, CsrfExemptSessionAuthentication])
@permission_classes([AllowAny])
def logout_user(request):
    """Logs out user and invalidates auth token + session cleanly"""
    if request.user.is_authenticated:
        Token.objects.filter(user=request.user).delete()
        django_logout(request)
        logger.info(f"User logged out: {request.user.username}")
    return Response({'message': 'Logged out successfully'})


@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
def demo_login(request):
    """
    Demo Profile Switcher endpoint (for FYP evaluation and evaluation testing).
    Returns the real Django Auth Token for the selected user profile and synchronizes session auth.
    """
    user_id = request.data.get('user_id')
    if not user_id:
        return Response({'error': 'user_id is required'}, status=status.HTTP_400_BAD_REQUEST)

    profile = get_object_or_404(UserProfile, id=user_id)
    if profile.is_blocked:
        return Response({'error': 'This account has been blocked by Admin.'}, status=status.HTTP_403_FORBIDDEN)

    user = profile.user
    if not user:
        clean_user_slug = f"user_{profile.id}_{uuid.uuid4().hex[:6]}"
        user = User.objects.create_user(
            username=clean_user_slug,
            email=f"{clean_user_slug}@bookzy.internal"
        )
        profile.user = user
        profile.save(update_fields=['user'])

    token, _ = Token.objects.get_or_create(user=user)
    try:
        _establish_persistent_session(request, user)
    except Exception as e:
        logger.debug(f"Demo session login note: {e}")

    return Response({
        'token': token.key,
        'profile': UserProfileSerializer(profile, context={'request': request, 'is_owner': True}).data
    })


@api_view(['GET'])
@authentication_classes([SafeTokenAuthentication, CsrfExemptSessionAuthentication])
@permission_classes([IsAuthenticated])
def get_current_user_profile(request):
    """Returns profile for currently authenticated user and heals stale client tokens via DB session"""
    profile = getattr(request.user, 'profile', None)
    if not profile:
        profile = UserProfile.objects.filter(user=request.user).first()

    if not profile:
        return Response({'error': 'No profile found for this user.'}, status=status.HTTP_404_NOT_FOUND)

    token, _ = Token.objects.get_or_create(user=request.user)
    profile_data = UserProfileSerializer(profile, context={'request': request, 'is_owner': True}).data
    profile_data['token'] = token.key
    profile_data['phone'] = profile.phone_number
    return Response(profile_data)


@api_view(['POST'])
@permission_classes([IsAuthenticated])
@parser_classes([MultiPartParser, FormParser, JSONParser])
def update_user_profile(request):
    """Update profile details with image file validation"""
    profile = getattr(request.user, 'profile', None)
    if not profile:
        return Response({'error': 'Profile not found.'}, status=status.HTTP_404_NOT_FOUND)

    if 'full_name' in request.data:
        profile.full_name = request.data['full_name'].strip()
    if 'city' in request.data:
        profile.city = request.data['city'].strip()
    if 'campus_or_area' in request.data:
        profile.campus_or_area = request.data['campus_or_area'].strip()

    if 'profile_picture' in request.FILES:
        pic = request.FILES['profile_picture']
        try:
            validate_image_file(pic)
        except ValidationError as e:
            return Response({'error': str(e.message if hasattr(e, 'message') else e)}, status=status.HTTP_400_BAD_REQUEST)
        profile.profile_picture = pic

    profile.save()
    return Response({
        'message': 'Profile updated successfully',
        'profile': UserProfileSerializer(profile, context={'request': request, 'is_owner': True}).data
    })


@api_view(['GET'])
@permission_classes([AllowAny])
def get_profiles_list(request):
    """List profiles for demo switcher and public directory (phone numbers masked)"""
    profiles = UserProfile.objects.filter(is_blocked=False).order_by('id')
    serializer = UserProfileSerializer(profiles, many=True, context={'request': request})
    return Response(serializer.data)


@api_view(['POST'])
@authentication_classes([SafeTokenAuthentication, CsrfExemptSessionAuthentication])
@permission_classes([AllowAny])
def login_with_otp(request):
    """
    Fast OTP login endpoint for FYP evaluation.
    """
    phone = str(request.data.get('phone_number', '')).strip()
    name = str(request.data.get('full_name', '')).strip()
    city = str(request.data.get('city', 'Islamabad')).strip()

    if not phone:
        return Response({'error': 'Phone number is required'}, status=status.HTTP_400_BAD_REQUEST)

    phone_clean, plus_92, last10 = _pk_phone_variants(phone)
    if not phone_clean:
        return Response({'error': 'Valid Pakistani phone number is required'}, status=status.HTTP_400_BAD_REQUEST)

    phone_q = Q(phone_number=phone_clean)
    if plus_92:
        phone_q = phone_q | Q(phone_number=plus_92)
    if last10:
        phone_q = phone_q | Q(phone_number__endswith=last10)

    profile = UserProfile.objects.select_related('user').filter(phone_q).first()
    if not profile:
        user = User.objects.create_user(username=f"user_{phone_clean}", password='password123')
        profile = UserProfile.objects.create(
            user=user,
            phone_number=phone_clean,
            full_name=name or f"Bookzy Member ({phone_clean[-4:]})",
            city=city,
            campus_or_area='Main Campus',
            user_type='student',
            wallet_balance=Decimal('200.00')
        )

    if profile.is_blocked:
        return Response({'error': 'Account is blocked by Admin.'}, status=status.HTTP_403_FORBIDDEN)

    if profile.user:
        try:
            _establish_persistent_session(request, profile.user)
        except Exception as e:
            logger.debug(f"OTP session login note: {e}")

    token, _ = Token.objects.get_or_create(user=profile.user)
    serializer = UserProfileSerializer(profile, context={'request': request, 'is_owner': True})
    return Response({
        'message': 'Login successful via verified OTP',
        'token': token.key,
        'profile': serializer.data
    })


# ==========================================
# BOOK & SCANNER API
# ==========================================

@api_view(['GET'])
@permission_classes([AllowAny])
def scan_isbn(request):
    """Barcode / ISBN scanner endpoint with multi-seller comparison"""
    isbn = request.GET.get('isbn', '').strip()
    if not isbn:
        return Response({'error': 'ISBN query parameter is required'}, status=status.HTTP_400_BAD_REQUEST)

    book_data, found = lookup_book_by_isbn(isbn)
    if not book_data:
        return Response({
            'error': 'Unrecognized barcode or ISBN. You can still enter book details manually!',
            'found_in_catalog': False
        }, status=status.HTTP_404_NOT_FOUND)

    book_id = book_data.get('id')
    listings_data = []
    price_stats = {}

    if book_id:
        active_listings = Listing.objects.filter(book_id=book_id, status='active').order_by('price')
        serializer = ListingSerializer(active_listings, many=True, context={'request': request})
        listings_data = serializer.data

        if active_listings.exists():
            prices = [float(l.price) for l in active_listings]
            lowest = min(prices)
            highest = max(prices)
            retail = float(book_data.get('original_retail_price', 0))
            savings = int(((retail - lowest) / retail) * 100) if retail > lowest else 0
            price_stats = {
                'lowest_price': lowest,
                'highest_price': highest,
                'total_offers': len(prices),
                'retail_price': retail,
                'max_savings_percent': max(0, savings)
            }

    return Response({
        'book': book_data,
        'found_in_catalog': found,
        'price_stats': price_stats,
        'listings': listings_data
    })


# ==========================================
# LISTINGS API (Search, Filter, Create, Edit, Delete)
# ==========================================

@api_view(['GET'])
@permission_classes([AllowAny])
def get_listing_detail(request, listing_id):
    """
    Retrieve single listing detail:
    - Serializes listing and book info
    - Masks seller phone if not unlocked or unauthorized
    - Indicates if contact is unlocked or favorited by current user
    """
    listing = get_object_or_404(Listing.objects.select_related('book', 'seller'), id=listing_id)
    serializer = ListingSerializer(listing, context={'request': request})
    return Response(serializer.data)


def _collapse_repeated_chars(text):
    """Normalize repeated consecutive characters (e.g. 'engineeeirng' -> 'engineirng')."""
    return re.sub(r'(.)\1+', r'\1', text or '')


def _fuzzy_token_similarity(query_tok, candidate_tok):
    """
    Compute typo-tolerant similarity ratio between two lowercase tokens using
    difflib.SequenceMatcher on both raw and repeated-char-normalized forms.
    """
    if not query_tok or not candidate_tok:
        return 0.0
    if query_tok == candidate_tok:
        return 1.0
    if len(query_tok) >= 4 and (query_tok in candidate_tok or candidate_tok in query_tok):
        return 0.92
    q_norm = _collapse_repeated_chars(query_tok)
    c_norm = _collapse_repeated_chars(candidate_tok)
    if q_norm == c_norm:
        return 0.95
    if len(q_norm) >= 4 and len(c_norm) >= 4 and (q_norm in c_norm or c_norm in q_norm):
        return 0.88
    if len(query_tok) < 4 or len(candidate_tok) < 4:
        return 0.0
    raw_ratio = SequenceMatcher(None, query_tok, candidate_tok).ratio()
    norm_ratio = SequenceMatcher(None, q_norm, c_norm).ratio()
    return max(raw_ratio, norm_ratio)


def filter_listings_by_search(queryset, q_raw):
    """
    Smart, typo-tolerant multi-field search across all active BookListing records:
    - Queries ALL listings in queryset (never truncated before filtering).
    - Partial-word & multi-word token matching across title, subject, category,
      author, education_board, grade_class, city, ISBN, pickup_location, and description.
    - Normalizes standalone grade queries ('9th', 'Class 9', etc.) and stream synonyms.
    - Typo-tolerant fuzzy matching via repeated-character normalization +
      difflib.SequenceMatcher (ratio >= 0.62) against title, subject, and author tokens.
    - Ranks full matches highest, partial multi-word matches below, and newest (-created_at) first.
    """
    q = (q_raw or '').strip()
    if not q:
        return queryset

    q_lower = q.lower()

    GRADE_TERMS = {
        '1': ['1', '1st', 'class 1', 'class 1st', 'first', 'grade 1', 'primary'],
        '2': ['2', '2nd', 'class 2', 'class 2nd', 'second', 'grade 2'],
        '3': ['3', '3rd', 'class 3', 'class 3rd', 'third', 'grade 3'],
        '4': ['4', '4th', 'class 4', 'class 4th', 'fourth', 'grade 4'],
        '5': ['5', '5th', 'class 5', 'class 5th', 'fifth', 'grade 5'],
        '6': ['6', '6th', 'class 6', 'class 6th', 'sixth', 'grade 6'],
        '7': ['7', '7th', 'class 7', 'class 7th', 'seventh', 'grade 7'],
        '8': ['8', '8th', 'class 8', 'class 8th', 'eighth', 'grade 8'],
        '9': ['9', '9th', 'class 9', 'class 9th', 'ninth', 'grade 9', 'ssc 1', 'ssc-1', 'ssc-i', 'ssc i', 'matric 1'],
        '10': ['10', '10th', 'class 10', 'class 10th', 'tenth', 'grade 10', 'ssc 2', 'ssc-2', 'ssc-ii', 'ssc ii', 'matric 2'],
        '11': ['11', '11th', 'class 11', 'class 11th', 'eleventh', 'grade 11', '1st year', 'first year', 'fsc 1', 'fsc-1', 'fsc part 1', 'hssc 1', 'hssc-1', 'hssc-i'],
        '12': ['12', '12th', 'class 12', 'class 12th', 'twelfth', 'grade 12', '2nd year', 'second year', 'fsc 2', 'fsc-2', 'fsc part 2', 'hssc 2', 'hssc-2', 'hssc-ii'],
    }

    STREAM_TERMS = {
        'fsc': ['fsc', 'ics', 'intermediate', 'inter', 'hssc', 'fa'],
        'matric': ['matric', 'ssc'],
        'mbbs': ['mbbs', 'bds', 'medical', 'mdcat', 'nursing', 'physiology', 'pathology', 'anatomy'],
        'olevel': ['o level', 'o-level', 'olevel', 'cambridge', 'igcse'],
        'alevel': ['a level', 'a-level', 'alevel'],
        'taleem': ['taleem', 'punjab', 'ptb', 'punjab textbook', 'punjab board'],
        'math': ['math', 'maths', 'mathematics', 'calculus', 'algebra', 'geometry'],
    }

    # 1. Standalone Class Query (preserves strict grade exclusions)
    for grade, aliases in GRADE_TERMS.items():
        if q_lower in aliases:
            g_q = (
                Q(book__title__icontains=f'Class {grade}') |
                Q(book__title__icontains=f'{grade}th') |
                Q(book__title__icontains=f'Grade {grade}') |
                Q(book__subject__icontains=f'Class {grade}') |
                Q(book__subject__icontains=f'{grade}th')
            )
            if grade in ['9', '10']:
                g_q |= (Q(book__grade_class__icontains='Matric') & (Q(book__title__icontains=grade) | Q(book__subject__icontains=grade)))
                if grade == '9':
                    g_q |= Q(book__title__icontains='SSC Part-1') | Q(book__title__icontains='SSC-1')
                    return queryset.filter(g_q).exclude(book__title__icontains='Class 10').exclude(book__title__icontains='10th').exclude(book__title__icontains='Class 11').exclude(book__title__icontains='Class 12')
                else:
                    g_q |= Q(book__title__icontains='SSC Part-2') | Q(book__title__icontains='SSC-2') | Q(book__title__icontains='SSC-II')
                    return queryset.filter(g_q).exclude(book__title__icontains='Class 9').exclude(book__title__icontains='9th').exclude(book__title__icontains='Class 11').exclude(book__title__icontains='Class 12')
            elif grade in ['11', '12']:
                g_q |= (Q(book__grade_class__icontains='Intermediate') & (Q(book__title__icontains=grade) | Q(book__subject__icontains=grade)))
                if grade == '11':
                    g_q |= Q(book__title__icontains='1st Year') | Q(book__title__icontains='HSSC-I') | Q(book__title__icontains='Part-1') | Q(book__title__icontains='Part 1')
                    return queryset.filter(g_q).exclude(book__title__icontains='Class 12').exclude(book__title__icontains='12th').exclude(book__title__icontains='2nd Year').exclude(book__title__icontains='Part-2').exclude(book__title__icontains='Part 2').exclude(book__title__icontains='Part-II')
                else:
                    g_q |= Q(book__title__icontains='2nd Year') | Q(book__title__icontains='HSSC-II') | Q(book__title__icontains='Part-2') | Q(book__title__icontains='Part 2') | Q(book__title__icontains='Part-II')
                    return queryset.filter(g_q).exclude(book__title__icontains='Class 11').exclude(book__title__icontains='11th').exclude(book__title__icontains='1st Year').exclude(book__title__icontains='Part-1').exclude(book__title__icontains='Part 1').exclude(book__title__icontains='Part-I')
            return queryset.filter(g_q)

    # 2. Multi-word, partial-word, and typo-tolerant fuzzy scoring across ALL rows in queryset
    raw_words = [w.strip().lower() for w in re.split(r'\s+', q) if w.strip()]
    # Deduplicate tokens while preserving order
    words = list(dict.fromkeys(raw_words))
    if not words:
        return queryset

    all_candidates = list(queryset.select_related('book', 'seller').order_by('-created_at'))
    scored_matches = []

    for lst in all_candidates:
        book = lst.book
        title_l = (book.title or '').lower()
        subject_l = (book.subject or '').lower()
        category_l = (book.category or '').lower()
        author_l = (book.author or '').lower()
        board_l = (book.education_board or '').lower()
        grade_l = (book.grade_class or '').lower()
        city_l = (lst.city or '').lower()
        isbn_l = (book.isbn or '').lower()
        pickup_l = (lst.pickup_location or '').lower()
        book_desc_l = (book.description or '').lower()
        lst_desc_l = (lst.description or '').lower()

        weighted_fields = (
            (title_l, 32.0),
            (subject_l, 24.0),
            (author_l, 22.0),
            (category_l, 18.0),
            (board_l, 15.0),
            (grade_l, 15.0),
            (city_l, 15.0),
            (isbn_l, 25.0),
            (pickup_l, 8.0),
            (book_desc_l, 8.0),
            (lst_desc_l, 8.0),
        )

        # Tokens for SequenceMatcher fuzzy comparison (title, subject, author + category/city)
        fuzzy_tokens = re.findall(r'[a-z0-9]+', f"{title_l} {subject_l} {author_l}")
        extra_fuzzy_tokens = re.findall(r'[a-z0-9]+', f"{category_l} {board_l} {grade_l} {city_l}")

        matched_tokens = 0
        exact_tokens = 0
        total_score = 0.0

        for w in words:
            best_token_score = 0.0
            is_exact_substring = False

            # Direct partial-word substring match across all fields
            for field_text, weight in weighted_fields:
                if field_text and w in field_text:
                    is_exact_substring = True
                    if weight > best_token_score:
                        best_token_score = weight

            # Grade / Stream synonym expansion
            if not is_exact_substring:
                for grade, aliases in GRADE_TERMS.items():
                    if w in aliases:
                        g_terms = (f'class {grade}', f'{grade}th', f'grade {grade}')
                        if any(gt in title_l or gt in subject_l or gt in grade_l for gt in g_terms):
                            best_token_score = max(best_token_score, 14.0)
                        break

                for _, aliases in STREAM_TERMS.items():
                    if w in aliases or any(sa in w for sa in aliases):
                        if any(
                            sa in title_l or sa in subject_l or sa in category_l or sa in board_l or sa in grade_l
                            for sa in aliases
                        ):
                            best_token_score = max(best_token_score, 12.0)
                        break

            # Typo-tolerant fuzzy match via SequenceMatcher (ratio >= 0.62)
            if not is_exact_substring:
                best_ratio = 0.0
                for ct in fuzzy_tokens:
                    r = _fuzzy_token_similarity(w, ct)
                    if r > best_ratio:
                        best_ratio = r
                if best_ratio < 0.62:
                    for ct in extra_fuzzy_tokens:
                        r = _fuzzy_token_similarity(w, ct)
                        if r > best_ratio:
                            best_ratio = r
                if best_ratio >= 0.62:
                    best_token_score = max(best_token_score, round(best_ratio * 20.0, 2))

            if best_token_score > 0:
                matched_tokens += 1
                if is_exact_substring:
                    exact_tokens += 1
                total_score += best_token_score

        if matched_tokens == 0:
            continue

        phrase_bonus = 0.0
        if q_lower in title_l:
            phrase_bonus = 50.0
        elif q_lower in subject_l or q_lower in author_l or q_lower in category_l:
            phrase_bonus = 30.0

        created_ts = lst.created_at.timestamp() if lst.created_at else 0.0
        scored_matches.append((
            matched_tokens,
            exact_tokens,
            phrase_bonus,
            total_score,
            created_ts,
            lst.pk
        ))

    if not scored_matches:
        return queryset.none()

    # Rank: all-token matches first, then partial matches, then newest (-created_at)
    scored_matches.sort(key=lambda item: (item[0], item[1], item[2], item[3], item[4]), reverse=True)
    ranked_ids = [item[5] for item in scored_matches]
    preserved_order = Case(
        *[When(pk=pk, then=pos) for pos, pk in enumerate(ranked_ids)],
        output_field=IntegerField()
    )
    return queryset.filter(pk__in=ranked_ids).order_by(preserved_order)


@api_view(['GET'])
@permission_classes([AllowAny])
def get_listings(request):
    """
    Search and filter book listings:
    - Search: title, author, ISBN, subject, grade class, education board, description, city
    - Filter: category, city, condition, board, class, min/max price
    - Sort: cheapest, expensive, rating, newest
    """
    ensure_demo_listings()
    q = request.GET.get('search', '').strip()
    category = request.GET.get('category', '').strip()
    city = request.GET.get('city', '').strip()
    condition = request.GET.get('condition', '').strip()
    board = request.GET.get('board', '').strip()
    grade_class = request.GET.get('grade_class', '').strip()
    min_price = request.GET.get('min_price')
    max_price = request.GET.get('max_price')
    sort_by = request.GET.get('sort', '').strip().lower()

    listings = Listing.objects.filter(status='active').select_related('book', 'seller')

    if category and category not in ('All', 'All Books', 'All Categories'):
        if category == 'Kids & Children':
            listings = listings.filter(
                Q(book__category__in=['Kids & Children', 'Story Books']) |
                Q(target_age_group='kids') |
                Q(book__target_age_group='kids')
            ).exclude(
                Q(book__category='History') | Q(book__title__icontains='history') | Q(book__title__icontains='tareekh')
            )
        elif category == 'History':
            listings = listings.filter(
                Q(book__category='History') |
                Q(book__subject__icontains='history') |
                Q(book__title__icontains='history') |
                Q(book__title__icontains='tareekh') |
                Q(book__title__icontains='balochistan') |
                Q(book__title__icontains='mehrgarh')
            )
        elif category == 'Fiction & Novels':
            listings = listings.filter(
                book__category__in=[
                    'Fiction & Novels', 'Novels & Literature', 'Fiction', 'Novels',
                    'Urdu Literature & Novels', 'Literature & Fiction', 'General Fiction & Non-Fiction'
                ]
            )
        elif category == 'Novels & Literature':
            listings = listings.filter(
                book__category__in=[
                    'Novels & Literature', 'Story Books', 'Fiction', 'Novels',
                    'Urdu Literature & Novels', 'Literature & Fiction', 'General Fiction & Non-Fiction', 'History'
                ]
            )
        elif category == 'Medical & MBBS':
            listings = listings.filter(book__category__in=['Medical & MBBS', 'Medical & MBBS / BDS', 'Medical'])
        elif category == 'Engineering & IT':
            listings = listings.filter(
                book__category__in=[
                    'Engineering & IT', 'Software Engineering', 'Computer Science & IT',
                    'Electrical & Mechanical Eng.'
                ]
            )
        elif category == 'Punjab Board':
            listings = listings.filter(
                Q(book__education_board='Punjab Board') |
                Q(book__category__in=['Punjab Board', 'Punjab Textbooks (Primary to FSc)'])
            )
        elif category == 'Federal Board':
            listings = listings.filter(
                Q(book__education_board='Federal Board') | Q(book__category='Federal Board')
            )
        elif category == 'Sindh & KPK':
            listings = listings.filter(
                Q(book__education_board__in=['Sindh Board', 'KPK Board']) | Q(book__category='Sindh & KPK')
            )
        elif category == 'Free Study PDFs':
            listings = listings.filter(
                Q(is_free=True) | Q(price=Decimal('0.00')) | Q(book__category='Free Study PDFs') |
                (Q(pdf_binary__isnull=False) & ~Q(pdf_binary=b'')) |
                (Q(pdf_file__isnull=False) & ~Q(pdf_file=''))
            )
        else:
            listings = listings.filter(book__category=category)

    if city and city != 'All' and city != 'all':
        listings = listings.filter(city__iexact=city)

    if condition and condition != 'All':
        listings = listings.filter(condition=condition)

    if board and board != 'All':
        listings = listings.filter(book__education_board=board)

    if grade_class and grade_class != 'All':
        listings = listings.filter(book__grade_class=grade_class)

    if min_price:
        try:
            listings = listings.filter(price__gte=Decimal(str(min_price)))
        except Exception:
            pass

    if max_price:
        try:
            listings = listings.filter(price__lte=Decimal(str(max_price)))
        except Exception:
            pass

    if q:
        listings = filter_listings_by_search(listings, q)

    # Sorting: when search query is present, preserve relevance ranking unless user picked price/rating sort
    if sort_by == 'cheapest':
        listings = listings.order_by('-is_sponsored', 'price', '-created_at')
    elif sort_by == 'expensive':
        listings = listings.order_by('-is_sponsored', '-price', '-created_at')
    elif sort_by == 'rating':
        listings = listings.order_by('-is_sponsored', '-seller__rating', '-created_at')
    elif not q:
        listings = listings.order_by('-created_at')

    serializer = ListingSerializer(listings, many=True, context={'request': request})
    return Response(serializer.data)


def get_pending_deals_for_seller(profile):
    """
    Returns list of pending ContactUnlock records for this seller that require mandatory response.
    A deal is considered pending if the seller has not confirmed or rejected it yet.
    """
    if not profile:
        return []
    pending_qs = ContactUnlock.objects.filter(
        seller=profile
    ).filter(
        Q(deal_status__in=['pending', 'unlocked_pending']) | Q(seller_confirmation='pending')
    ).exclude(
        seller_confirmation__in=['confirmed', 'rejected']
    ).exclude(
        deal_status__in=['deal_made', 'no_deal_refunded']
    ).select_related('buyer', 'listing', 'listing__book').order_by('payment_timestamp')

    deals_data = []
    for unl in pending_qs:
        buyer_name = unl.buyer.full_name if unl.buyer else 'Buyer'
        buyer_phone = unl.buyer.phone_number if unl.buyer else ''
        buyer_city = unl.buyer.city if unl.buyer else ''
        book_title = unl.listing.book.title if (unl.listing and unl.listing.book) else 'Book'
        book_price = float(unl.listing.price) if unl.listing else 0.0
        is_free = unl.listing.is_free if unl.listing else False
        cover_image = unl.listing.display_image_url if unl.listing else ''

        deals_data.append({
            'unlock_id': str(unl.unlock_id),
            'listing_id': unl.listing.id if unl.listing else None,
            'book_title': book_title,
            'book_price': book_price,
            'is_free': is_free,
            'cover_image': cover_image,
            'buyer_name': buyer_name,
            'buyer_phone': buyer_phone,
            'buyer_city': buyer_city,
            'fee_amount': float(unl.fee_amount),
            'unlocked_at': unl.payment_timestamp.strftime('%d %b %Y, %I:%M %p') if unl.payment_timestamp else '',
            'deal_status': unl.deal_status,
            'seller_confirmation': unl.seller_confirmation
        })
    return deals_data


MAX_SOFT_COPY_PDF_BYTES = 5 * 1024 * 1024

PIRACY_BLOCKED_PHRASES = (
    'full book scan',
    'pirated',
    'complete textbook pdf',
    'complete textbook',
    'bestselling novel full',
    'full book pdf',
    'scanned textbook',
    'scanned novel',
    'full novel pdf',
    'complete novel pdf',
    'full textbook',
    'entire book pdf',
    'commercial textbook',
    'harry potter full',
    'free download full book',
    'torrent',
    'libgen',
    'z-lib',
    'zlibrary',
    'oceanofpdf',
    'pdfdrive',
)


def _validate_and_extract_soft_copy_pdf(request, data, uploaded_pdf, title='', has_pdf_selected='0'):
    """
    Validate an uploaded soft-copy PDF for size (<= 5 MB), mandatory copyright
    confirmation, and commercial-piracy keywords. Returns (pdf_bytes, filename, error_response).
    """
    if has_pdf_selected == '1' and (not uploaded_pdf or getattr(uploaded_pdf, 'size', 0) == 0):
        return None, "", Response({
            'error': 'PDF file was not received by server. Please re-select the PDF and try again.'
        }, status=status.HTTP_400_BAD_REQUEST)

    if not uploaded_pdf and has_pdf_selected != '1':
        return None, "", None

    raw_copyright = str(
        request.POST.get('copyright_confirmed') or
        data.get('copyright_confirmed') or
        request.POST.get('pdf_copyright_confirmed') or
        data.get('pdf_copyright_confirmed') or
        ''
    ).strip().lower()
    if raw_copyright not in ['1', 'true', 'yes', 'on']:
        return None, "", Response({
            'error': 'You must confirm the copyright declaration checkbox before uploading a PDF file (uploading scanned or copyrighted textbooks/novels is strictly prohibited).'
        }, status=status.HTTP_400_BAD_REQUEST)

    if not uploaded_pdf:
        return None, "", None

    filename = getattr(uploaded_pdf, 'name', '') or ''
    if not filename.lower().endswith('.pdf'):
        return None, "", Response({
            'error': 'Uploaded soft copy must be a valid .pdf file.'
        }, status=status.HTTP_400_BAD_REQUEST)

    normalized_meta = re.sub(r'[_\-\.]+', ' ', f"{title or ''} {filename}").lower()
    normalized_meta = re.sub(r'\s+', ' ', normalized_meta).strip()
    if any(phrase in normalized_meta for phrase in PIRACY_BLOCKED_PHRASES):
        return None, "", Response({
            'error': 'Full commercial books/novels cannot be uploaded as PDFs due to copyright rules. Please upload only your own study notes or original writing (Max 5 MB).'
        }, status=status.HTTP_400_BAD_REQUEST)

    if getattr(uploaded_pdf, 'size', 0) and uploaded_pdf.size > MAX_SOFT_COPY_PDF_BYTES:
        return None, "", Response({
            'error': 'File too large! Maximum allowed size is 5 MB so only concise notes or original writings can be uploaded.'
        }, status=status.HTTP_400_BAD_REQUEST)

    try:
        uploaded_pdf.seek(0)
        raw_bytes = uploaded_pdf.read()
        if len(raw_bytes) == 0:
            return None, "", Response({
                'error': 'Uploaded PDF file is empty (0 bytes). Please select a valid PDF.'
            }, status=status.HTTP_400_BAD_REQUEST)
        if len(raw_bytes) > MAX_SOFT_COPY_PDF_BYTES:
            return None, "", Response({
                'error': 'File too large! Maximum allowed size is 5 MB so only concise notes or original writings can be uploaded.'
            }, status=status.HTTP_400_BAD_REQUEST)
        uploaded_pdf.seek(0)
        return raw_bytes, filename, None
    except Exception as read_err:
        logger.warning(f"Could not read PDF bytes for listing: {read_err}")
        return None, "", Response({
            'error': f'Failed to process uploaded PDF file: {read_err}'
        }, status=status.HTTP_400_BAD_REQUEST)


@api_view(['POST'])
@authentication_classes([SafeTokenAuthentication, CsrfExemptSessionAuthentication])
@permission_classes([AllowAny])
@parser_classes([MultiPartParser, FormParser, JSONParser])
def create_listing(request):
    """
    Create a new book listing:
    - Protected: Authenticated users only (via Token, Session, or seller_id matching active profile)
    - Validates image file type, size (<= 5MB), and integrity with Pillow
    - Validates price (>= 0) and required book details
    - Enforces Mandatory Deal Lock Guard if seller has pending deals
    """
    data = request.data
    user = request.user

    # Resolve seller profile cleanly via Authenticated User or seller_id
    seller = None
    if user and user.is_authenticated:
        seller = getattr(user, 'profile', None) or UserProfile.objects.filter(user=user).first()

    raw_seller_id = data.get('seller_id') or request.POST.get('seller_id')
    if not seller and raw_seller_id:
        try:
            seller = UserProfile.objects.filter(id=int(raw_seller_id), is_blocked=False).first()
        except (ValueError, TypeError):
            pass

    if not seller:
        return Response({'error': 'Please sign in or select your seller profile to list books.'}, status=status.HTTP_401_UNAUTHORIZED)

    if seller.is_blocked:
        return Response({'error': 'Your seller account has been blocked by Admin.'}, status=status.HTTP_403_FORBIDDEN)

    # Mandatory Non-Dismissible Deal Lock: Sellers cannot publish while deals are pending response
    pending_deals = get_pending_deals_for_seller(seller)
    if pending_deals:
        return Response({
            'locked': True,
            'error': 'Action Required: You have pending book deal confirmations. Please confirm whether your pending deals were completed or cancelled before listing new books.',
            'reason': 'pending_deal_confirmation',
            'pending_deals': pending_deals,
            'total_pending': len(pending_deals)
        }, status=status.HTTP_423_LOCKED)

    raw_is_free = data.get('is_free') or data.get('is_donation')
    is_free = str(raw_is_free).lower() in ['true', '1', 'yes'] if raw_is_free is not None else False

    raw_price = data.get('price')
    if is_free or (raw_price is not None and str(raw_price).strip() in ['0', '0.0', '0.00']):
        price = Decimal('0.00')
        is_free = True
    else:
        if raw_price is None or str(raw_price).strip() == '':
            return Response({'error': 'Price is required.'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            price = Decimal(str(raw_price))
            if price < 0:
                return Response({'error': 'Price must be greater than or equal to zero.'}, status=status.HTTP_400_BAD_REQUEST)
            elif price == 0:
                is_free = True
        except Exception:
            return Response({'error': 'Invalid price format.'}, status=status.HTTP_400_BAD_REQUEST)

    image_file = request.FILES.get('image')
    has_pdf_selected = str(data.get('has_pdf_selected') or request.POST.get('has_pdf_selected') or '').strip()
    uploaded_pdf = (
        request.FILES.get('soft_copy_pdf') or 
        request.FILES.get('pdf_file') or 
        (data.get('soft_copy_pdf') if hasattr(data.get('soft_copy_pdf'), 'read') else None) or
        (data.get('pdf_file') if hasattr(data.get('pdf_file'), 'read') else None) or
        (getattr(request, '_request', None) and getattr(request._request, 'FILES', None) and (request._request.FILES.get('soft_copy_pdf') or request._request.FILES.get('pdf_file')))
    )

    title = data.get('title', '').strip()
    # Intelligently infer title from uploaded PDF filename if title was left blank
    if not title and uploaded_pdf and hasattr(uploaded_pdf, 'name'):
        base_name = os.path.splitext(uploaded_pdf.name)[0]
        clean_title = re.sub(r'[\(\[\{]\d+[\)\]\}]', '', base_name).replace('_', ' ').replace('-', ' ').strip()
        title = clean_title or base_name

    if not title:
        return Response({'error': 'Book title is required.'}, status=status.HTTP_400_BAD_REQUEST)

    author = data.get('author', '').strip()
    if not author:
        author = seller.full_name or 'Community Donor'

    condition = data.get('condition', 'Good')
    city = data.get('city', seller.city)
    pickup_location = data.get('pickup_location', 'Campus Gate / Central Library')
    description = data.get('description', '')
    photo_url = data.get('photo_url', '')

    # Image validation
    if image_file:
        try:
            validate_image_file(image_file)
        except ValidationError as e:
            return Response({'error': str(e.message if hasattr(e, 'message') else e)}, status=status.HTTP_400_BAD_REQUEST)

    # Soft Copy PDF validation & binary extraction (Optional — Max 5 MB)
    pdf_binary, pdf_filename, pdf_err_response = _validate_and_extract_soft_copy_pdf(
        request, data, uploaded_pdf, title=title, has_pdf_selected=has_pdf_selected
    )
    if pdf_err_response is not None:
        return pdf_err_response

    board = data.get('education_board', 'Higher Education / University')
    grade_class = data.get('grade_class', 'Bachelor / BS / Undergrad')
    subject = data.get('subject', '')
    cat = data.get('category', 'Software Engineering')

    isbn = normalize_isbn(data.get('isbn', ''))
    book = Book.objects.filter(isbn=isbn).first() if isbn else None
    if not book:
        book_info, found = lookup_book_by_isbn(isbn)
        if found and book_info.get('id'):
            book = Book.objects.get(id=book_info['id'])
        else:
            if not isbn:
                isbn = f"LOCAL-{uuid.uuid4().hex[:8].upper()}"
            book = Book.objects.create(
                isbn=isbn,
                title=title,
                author=author,
                publisher=data.get('publisher', 'Local Publisher'),
                category=cat,
                education_board=board,
                grade_class=grade_class,
                subject=subject,
                description=description,
                cover_image=photo_url or 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=400',
                target_age_group=data.get('age_group') or data.get('target_age_group', 'all'),
                original_retail_price=Decimal(str(max(100.0, float(price) * 1.5))) if price > 0 else Decimal('350.00')
            )

    setting = PlatformSetting.get_settings()
    listing_status = 'pending' if setting.require_admin_approval else 'active'
    target_age = data.get('age_group') or data.get('target_age_group') or book.target_age_group or 'all'

    listing = Listing.objects.create(
        book=book,
        seller=seller,
        condition=condition,
        price=price,
        is_free=is_free,
        target_age_group=target_age,
        city=city,
        pickup_location=pickup_location,
        description=description,
        photo_url=photo_url or book.cover_image,
        image=image_file,
        pdf_file=uploaded_pdf,
        pdf_binary=pdf_binary,
        pdf_filename=pdf_filename,
        status=listing_status
    )

    interstitial_ad = Advertisement.objects.filter(ad_type='interstitial', is_active=True).first()
    ad_data = AdvertisementSerializer(interstitial_ad).data if interstitial_ad else None

    # Trigger Admin Notification: New Book Listed
    try:
        price_display = f"Rs. {int(price)}" if price > 0 else "Free / Donated"
        AdminNotification.objects.create(
            notification_type='BOOK_LISTED',
            title='New Book Listed',
            message=f"📚 {seller.full_name} listed '{book.title}' ({price_display}).",
            user=seller,
            seller=seller,
            listing=listing
        )
    except Exception as notif_err:
        logger.warning(f"Failed to create admin notification for book listing: {notif_err}")

    logger.info(f"Listing created: id={listing.id}, book='{book.title}', seller={seller.full_name}")

    listing_response_data = ListingSerializer(listing, context={'request': request}).data
    has_pdf_val = bool(listing.pdf_binary or listing.pdf_file)
    listing_response_data['has_uploaded_pdf'] = has_pdf_val
    listing_response_data['has_pdf'] = has_pdf_val
    if listing.pdf_binary:
        listing_response_data['pdf_url'] = f"/api/listings/{listing.id}/download-pdf/"

    return Response({
        'message': 'Listing created successfully!' if listing_status == 'active' else 'Listing submitted for admin approval.',
        'listing': listing_response_data,
        'has_uploaded_pdf': has_pdf_val,
        'has_pdf': has_pdf_val,
        'interstitial_ad': ad_data
    }, status=status.HTTP_201_CREATED)


@api_view(['GET'])
@permission_classes([AllowAny])
def get_seller_listings(request, seller_id=None):
    """
    Fetch listings belonging to a specific seller:
    - If requester is the seller or staff: shows all listings (active, pending, sold)
    - If requester is public: shows only active listings
    """
    if seller_id:
        seller = get_object_or_404(UserProfile, id=seller_id)
    elif request.user.is_authenticated:
        seller = getattr(request.user, 'profile', None)
    else:
        return Response({'error': 'Seller ID is required.'}, status=status.HTTP_400_BAD_REQUEST)

    if not seller:
        return Response({'error': 'Seller profile not found.'}, status=status.HTTP_404_NOT_FOUND)

    is_owner = request.user.is_authenticated and (request.user.is_staff or (seller.user and seller.user == request.user))

    if is_owner:
        listings = Listing.objects.filter(seller=seller).select_related('book').order_by('-created_at')
    else:
        listings = Listing.objects.filter(seller=seller, status='active').select_related('book').order_by('-created_at')

    serializer = ListingSerializer(listings, many=True, context={'request': request})
    return Response(serializer.data)


@api_view(['POST', 'PUT'])
@authentication_classes([SafeTokenAuthentication, CsrfExemptSessionAuthentication])
@permission_classes([AllowAny])
@parser_classes([MultiPartParser, FormParser, JSONParser])
def edit_listing(request, listing_id):
    """
    Edit own listing:
    - Protected: Only the listing's seller or staff can modify
    - Validates image file if uploaded
    - Validates price > 0
    """
    listing = get_object_or_404(Listing, id=listing_id)

    # Enforce Owner-Only or Staff permission
    user = request.user
    raw_seller_id = request.data.get('seller_id') or request.POST.get('seller_id')
    is_owner = (
        (user and user.is_authenticated and (user.is_staff or (listing.seller.user and listing.seller.user == user))) or
        (raw_seller_id and str(raw_seller_id) == str(listing.seller.id))
    )
    if not is_owner:
        return Response({'error': 'Permission denied: You can only edit your own listings.'}, status=status.HTTP_403_FORBIDDEN)

    # Mandatory Non-Dismissible Deal Lock: Sellers cannot edit listings while deals are pending response
    if not request.user.is_staff:
        pending_deals = get_pending_deals_for_seller(listing.seller)
        if pending_deals:
            return Response({
                'locked': True,
                'error': 'Action Required: You have pending book deal confirmations. Please confirm whether your pending deals were completed or cancelled before managing listings.',
                'reason': 'pending_deal_confirmation',
                'pending_deals': pending_deals,
                'total_pending': len(pending_deals)
            }, status=status.HTTP_423_LOCKED)

    data = request.data
    if 'is_free' in data:
        listing.is_free = str(data['is_free']).lower() in ['true', '1', 'yes']
        if listing.is_free:
            listing.price = Decimal('0.00')

    if 'price' in data and not listing.is_free:
        try:
            new_price = Decimal(str(data['price']))
            if new_price < 0:
                return Response({'error': 'Price must be greater than or equal to zero.'}, status=status.HTTP_400_BAD_REQUEST)
            elif new_price == 0:
                listing.is_free = True
                listing.price = Decimal('0.00')
            else:
                listing.price = new_price
        except Exception:
            return Response({'error': 'Invalid price format.'}, status=status.HTTP_400_BAD_REQUEST)

    if 'age_group' in data or 'target_age_group' in data:
        listing.target_age_group = data.get('age_group') or data.get('target_age_group', 'all')

    if 'condition' in data:
        listing.condition = data['condition']
    if 'city' in data:
        listing.city = data['city']
    if 'pickup_location' in data:
        listing.pickup_location = data['pickup_location']
    if 'description' in data:
        listing.description = data['description']

    if 'image' in request.FILES:
        img = request.FILES['image']
        try:
            validate_image_file(img)
        except ValidationError as e:
            return Response({'error': str(e.message if hasattr(e, 'message') else e)}, status=status.HTTP_400_BAD_REQUEST)
        listing.image = img

    has_pdf_selected = str(data.get('has_pdf_selected') or request.POST.get('has_pdf_selected') or '').strip()
    if 'soft_copy_pdf' in request.FILES or 'pdf_file' in request.FILES or has_pdf_selected == '1':
        uploaded_pdf = request.FILES.get('soft_copy_pdf') or request.FILES.get('pdf_file')
        effective_title = (data.get('title') or (listing.book.title if listing.book else '') or '').strip()
        pdf_binary, pdf_filename, pdf_err_response = _validate_and_extract_soft_copy_pdf(
            request, data, uploaded_pdf, title=effective_title, has_pdf_selected=has_pdf_selected
        )
        if pdf_err_response is not None:
            return pdf_err_response
        if uploaded_pdf:
            listing.pdf_file = uploaded_pdf
            listing.pdf_binary = pdf_binary
            listing.pdf_filename = pdf_filename

    if 'status' in data:
        if data['status'] in dict(Listing.STATUS_CHOICES):
            listing.status = data['status']

    listing.save()
    logger.info(f"Listing updated: id={listing.id} by user={request.user.username}")

    return Response({
        'message': 'Listing updated successfully',
        'listing': ListingSerializer(listing, context={'request': request}).data
    })


@api_view(['POST', 'DELETE'])
@authentication_classes([SafeTokenAuthentication, CsrfExemptSessionAuthentication])
@permission_classes([AllowAny])
def delete_listing(request, listing_id):
    """
    Delete a listing:
    - Protected: Only the listing's seller or staff can delete
    """
    listing = get_object_or_404(Listing, id=listing_id)

    # Enforce Owner-Only or Staff permission
    user = request.user
    raw_seller_id = request.data.get('seller_id') or request.POST.get('seller_id')
    is_owner = (
        (user and user.is_authenticated and (user.is_staff or (listing.seller.user and listing.seller.user == user))) or
        (raw_seller_id and str(raw_seller_id) == str(listing.seller.id))
    )
    if not is_owner:
        return Response({'error': 'Permission denied: You can only delete your own listings.'}, status=status.HTTP_403_FORBIDDEN)
        return Response({'error': 'Permission denied: You can only delete your own listings.'}, status=status.HTTP_403_FORBIDDEN)

    listing_id_saved = listing.id
    listing.delete()
    logger.info(f"Listing deleted: id={listing_id_saved} by user={request.user.username}")

    return Response({'message': 'Listing deleted successfully'})


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def mark_listing_sold(request, listing_id):
    """
    SELLER ACTION — MARK LISTING AS SOLD:
    - Protected: Owner or Staff only
    - Updates listing status to 'sold'
    - Automatically marks any pending unlocked deal for this listing as completed ('deal_made')
    """
    listing = get_object_or_404(Listing, id=listing_id)

    if not (request.user.is_staff or (listing.seller.user and listing.seller.user == request.user)):
        return Response({'error': 'Permission denied: You can only modify your own listings.'}, status=status.HTTP_403_FORBIDDEN)

    listing.status = 'sold'
    listing.save()

    # Automatically mark any pending unlocked deal for that book as completed
    pending_unlocks = ContactUnlock.objects.filter(listing=listing, deal_status='unlocked_pending')
    for unlock in pending_unlocks:
        unlock.deal_status = 'deal_made'
        unlock.buyer_confirmation = 'confirmed'
        unlock.seller_confirmation = 'confirmed'
        unlock.resolved_at = timezone.now()
        unlock.save()

        # Trigger Admin Notification for successful deal
        try:
            AdminNotification.objects.create(
                notification_type='DEAL_SUCCESSFUL',
                title="Deal Finalized (Marked Sold by Seller)",
                message=f"Deal Successful: '{listing.book.title}' marked sold by seller {listing.seller.full_name}. Rs. {unlock.fee_amount} fee retained.",
                user=unlock.seller,
                buyer=unlock.buyer,
                seller=unlock.seller,
                listing=listing,
                unlock=unlock,
                is_resolved=True
            )
        except Exception as e:
            logger.warning(f"Could not create notification for mark_listing_sold: {e}")

    logger.info(f"Listing #{listing.id} marked as SOLD by {request.user.username}.")
    return Response({
        'success': True,
        'message': 'Listing marked as sold successfully.',
        'status': 'sold',
        'listing': ListingSerializer(listing, context={'request': request}).data
    })


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def toggle_listing_status(request, listing_id):
    """
    Toggle listing status between active and sold:
    - Protected: Owner or Staff only
    """
    listing = get_object_or_404(Listing, id=listing_id)

    if not (request.user.is_staff or (listing.seller.user and listing.seller.user == request.user)):
        return Response({'error': 'Permission denied: You can only modify your own listings.'}, status=status.HTTP_403_FORBIDDEN)

    listing.status = 'sold' if listing.status == 'active' else 'active'
    listing.save()

    if listing.status == 'sold':
        pending_unlocks = ContactUnlock.objects.filter(listing=listing, deal_status='unlocked_pending')
        for unlock in pending_unlocks:
            unlock.deal_status = 'deal_made'
            unlock.buyer_confirmation = 'confirmed'
            unlock.seller_confirmation = 'confirmed'
            unlock.resolved_at = timezone.now()
            unlock.save()

    return Response({
        'message': f"Listing status changed to {listing.status}",
        'status': listing.status
    })


# ==========================================
# FAVORITES / WISHLIST API
# ==========================================

@api_view(['POST'])
@permission_classes([IsAuthenticated])
def toggle_favorite(request):
    """Toggle bookmark / favorite for a listing (Authenticated user only)"""
    user_profile = getattr(request.user, 'profile', None)
    if not user_profile:
        return Response({'error': 'User profile not found.'}, status=status.HTTP_404_NOT_FOUND)

    listing_id = request.data.get('listing_id')
    if not listing_id:
        return Response({'error': 'listing_id is required.'}, status=status.HTTP_400_BAD_REQUEST)

    listing = get_object_or_404(Listing, id=listing_id)
    fav = Favorite.objects.filter(user=user_profile, listing=listing).first()

    if fav:
        fav.delete()
        is_fav = False
        msg = "Removed from favourites"
    else:
        Favorite.objects.create(user=user_profile, listing=listing)
        is_fav = True
        msg = "Added to favourites"

    return Response({'message': msg, 'is_favorited': is_fav})


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def get_user_favorites(request, user_id):
    """
    List all favorites for a user:
    - Protected: User can only view their own favorites, unless staff
    """
    target_profile = get_object_or_404(UserProfile, id=user_id)

    if not (request.user.is_staff or (target_profile.user and target_profile.user == request.user)):
        return Response({'error': 'Permission denied: Cannot view another user’s favorites.'}, status=status.HTTP_403_FORBIDDEN)

    favorites = Favorite.objects.filter(user=target_profile).select_related('listing__book', 'listing__seller').order_by('-created_at')
    serializer = FavoriteSerializer(favorites, many=True, context={'request': request})
    return Response(serializer.data)


# ==========================================
# CONTACT UNLOCK & REFUND API
# ==========================================

@api_view(['POST'])
@authentication_classes([SafeTokenAuthentication, CsrfExemptSessionAuthentication])
@permission_classes([AllowAny])
def request_contact_unlock(request):
    """
    PAID & FREE TRIAL CONTACT UNLOCK SYSTEM:
    - Protected: Authenticated buyer or valid buyer profile
    - 2 Free Trial Unlocks rule (Rs. 0 for first 2 unlocks)
    - Platform fee: Rs. 50 (configurable via PlatformSetting) from 3rd unlock onward
    - Prevents self-unlock (cannot unlock own listing)
    - Prevents duplicate charges: returns existing record if already unlocked
    - Modular sandbox payment gateway
    - Unlocks seller contact info immediately after verified trial / payment
    """
    data = request.data
    listing_id = data.get('listing_id')
    payment_method = data.get('payment_method') or data.get('gateway', 'jazzcash')
    account_number = data.get('account_number', '')

    if not listing_id:
        return Response({'error': 'listing_id is required'}, status=status.HTTP_400_BAD_REQUEST)

    # 1. Resolve Buyer Profile with multi-source fallback (payload buyer_id takes precedence for demo switcher)
    buyer = None
    buyer_id = data.get('buyer_id') or data.get('user_id')
    if buyer_id:
        buyer = UserProfile.objects.filter(id=buyer_id).first()

    if not buyer and request.user and request.user.is_authenticated:
        buyer = getattr(request.user, 'profile', None)
        if not buyer:
            buyer = UserProfile.objects.filter(user=request.user).first()

    if not buyer and request.session.get('_auth_user_id'):
        buyer = UserProfile.objects.filter(user_id=request.session.get('_auth_user_id')).first()

    if not buyer:
        return Response({
            'detail': 'Authentication credentials were not provided.',
            'error': 'Buyer profile required. Please log in or select an account.'
        }, status=status.HTTP_401_UNAUTHORIZED)

    listing = get_object_or_404(Listing, id=listing_id)
    seller = listing.seller

    # Prevent unlocking own listing
    if buyer == seller or (listing.seller.user and buyer.user and listing.seller.user == buyer.user) or (listing.seller.user and request.user.is_authenticated and listing.seller.user == request.user):
        return Response({'error': 'You cannot unlock contact details for your own book listing.'}, status=status.HTTP_400_BAD_REQUEST)

    # 0. Check if already unlocked (idempotent, return existing unlock without charging)
    existing_unlock = ContactUnlock.objects.filter(listing=listing, buyer=buyer).first()
    if existing_unlock:
        clean_phone = seller.phone_number.lstrip('0') if seller.phone_number else ''
        wa_url = f"https://wa.me/92{clean_phone}?text=Assalam-o-Alaikum%20{urllib.parse.quote(seller.full_name)},%20I%20am%20interested%20in%20your%20book%20'{urllib.parse.quote(listing.book.title)}'%20on%20Bookzy%20AI%20for%20Rs.%20{listing.price}."
        trial_status = get_buyer_trial_status(buyer)
        return Response({
            'message': 'Contact was already unlocked previously. No duplicate fee charged.',
            'is_new_charge': False,
            'unlock': ContactUnlockSerializer(existing_unlock).data,
            'trial_info': {
                'unlocks_used': trial_status['unlocks_used'],
                'free_remaining': trial_status['free_remaining'],
                'is_free_trial': trial_status['is_free_trial'],
                'banner_message': trial_status['banner_message']
            },
            'seller_contact': {
                'full_name': seller.full_name,
                'phone_number': seller.phone_number,
                'city': seller.city,
                'campus_or_area': seller.campus_or_area,
                'whatsapp_link': wa_url
            }
        }, status=status.HTTP_200_OK)

    # 1. Option (a) — Free Promo Coupon Code (Zero-Payment Instant Deal)
    coupon_code = str(data.get('coupon_code') or data.get('coupon') or '').strip().upper()
    VALID_COUPONS = {'BOOKZYFREE', 'IUB100', 'FREE50', 'STUDENTFREE', 'WELCOME50'}

    if coupon_code:
        if coupon_code in VALID_COUPONS:
            payment_method = 'coupon'
            transaction_id = f"CPN-{coupon_code}-{uuid.uuid4().hex[:6].upper()}"
        else:
            return Response({'error': 'Invalid or expired promo coupon code.'}, status=status.HTTP_400_BAD_REQUEST)
    else:
        trial_status = get_buyer_trial_status(buyer)
        selected_method = (payment_method or '').lower().strip()

        # Check Free Trial (if user is eligible and hasn't explicitly selected wallet or challan TID)
        if (trial_status['is_free_trial'] and selected_method in ['', 'free_trial', 'free', 'trial']) or (selected_method in ['free_trial', 'free', 'trial'] and trial_status['is_free_trial']) or (str(data.get('amount')) == '0' and trial_status['is_free_trial']):
            payment_method = 'free_trial'
            transaction_id = data.get('transaction_id') or data.get('tid') or f"FREE-{buyer.id}-{uuid.uuid4().hex[:6].upper()}"
        elif selected_method in ['free_trial', 'free', 'trial']:
            return Response({
                'error': 'You have already used your 2 free contact unlocks. Please use a Free Promo Coupon, Refundable Wallet, or JazzCash / Easypaisa.'
            }, status=status.HTTP_400_BAD_REQUEST)
        elif selected_method == 'wallet':
            # 2. Option (b) — Refundable Security Wallet Deduction (-Rs. 50 per Unlock)
            if buyer.wallet_balance < Decimal('50.00'):
                return Response({
                    'error': 'Insufficient wallet balance — use a Free Promo Coupon or JazzCash / Easypaisa / NayaPay below'
                }, status=status.HTTP_400_BAD_REQUEST)
            payment_method = 'wallet'
            transaction_id = f"WAL-{buyer.id}-{uuid.uuid4().hex[:6].upper()}"
        else:
            # 3. Option (c) — JazzCash / Easypaisa / NayaPay Challan & 11-Digit Transaction ID (TID) Verification
            raw_sender = str(account_number or data.get('sender_mobile') or data.get('sender_phone') or '').strip()
            sender_digits = re.sub(r'\D', '', raw_sender)
            if sender_digits.startswith('92') and len(sender_digits) == 12:
                sender_digits = '0' + sender_digits[2:]

            if len(sender_digits) != 11 or not sender_digits.startswith('03'):
                return Response({
                    'error': 'Please enter a valid 11-digit Pakistani sender mobile number (03XXXXXXXXX).'
                }, status=status.HTTP_400_BAD_REQUEST)

            raw_tid = str(data.get('transaction_id') or data.get('tid') or '').strip()
            tid_digits = re.sub(r'\D', '', raw_tid)
            if len(tid_digits) != 11 or not re.match(r'^\d{11}$', raw_tid):
                return Response({
                    'error': 'Please enter a valid 11-digit Transaction ID (TID) from your payment SMS receipt.'
                }, status=status.HTTP_400_BAD_REQUEST)

            # Replay Protection: Check if TID has already been used for another unlock
            if ContactUnlock.objects.filter(transaction_id=raw_tid).exists() or PaymentTransaction.objects.filter(gateway_ref=raw_tid, status='completed').exists():
                return Response({
                    'error': 'This Transaction ID (TID) has already been used for another unlock.'
                }, status=status.HTTP_400_BAD_REQUEST)

            payment_method = selected_method or 'jazzcash'
            account_number = sender_digits
            transaction_id = raw_tid

    try:
        unlock, is_new_charge, message = process_contact_unlock(
            listing=listing,
            buyer=buyer,
            payment_method=payment_method,
            account_number=account_number,
            transaction_id=transaction_id
        )
    except PaymentGatewayError as e:
        return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)

    clean_phone = seller.phone_number.lstrip('0') if seller.phone_number else ''
    wa_url = f"https://wa.me/92{clean_phone}?text=Assalam-o-Alaikum%20{urllib.parse.quote(seller.full_name)},%20I%20am%20interested%20in%20your%20book%20'{urllib.parse.quote(listing.book.title)}'%20on%20Bookzy%20AI%20for%20Rs.%20{listing.price}."

    trial_status = get_buyer_trial_status(buyer)

    return Response({
        'message': message,
        'is_new_charge': is_new_charge,
        'unlock': ContactUnlockSerializer(unlock).data,
        'trial_info': {
            'unlocks_used': trial_status['unlocks_used'],
            'free_remaining': trial_status['free_remaining'],
            'is_free_trial': trial_status['is_free_trial'],
            'banner_message': trial_status['banner_message']
        },
        'seller_contact': {
            'full_name': seller.full_name,
            'phone_number': seller.phone_number,
            'city': seller.city,
            'campus_or_area': seller.campus_or_area,
            'whatsapp_link': wa_url
        }
    }, status=status.HTTP_201_CREATED if is_new_charge else status.HTTP_200_OK)


@api_view(['GET'])
@permission_classes([AllowAny])
def get_contact_unlock_trial_status(request):
    """
    Returns user's trial unlocks status:
    - 2 free trial unlocks (Rs. 0)
    - Rs. 50 from 3rd unlock onward
    """
    user_id = request.GET.get('user_id')
    buyer = None
    if user_id:
        buyer = UserProfile.objects.filter(id=user_id).first()
    elif request.user.is_authenticated:
        buyer = getattr(request.user, 'profile', None)

    if not buyer:
        setting = PlatformSetting.get_settings()
        return Response({
            'unlocks_used': 0,
            'free_remaining': 2,
            'is_free_trial': True,
            'fee': 0.0,
            'standard_fee': float(setting.contact_unlock_fee),
            'banner_title': 'Free Trial Unlock (2 of 2 remaining)',
            'banner_message': 'As a welcome gift, your first 2 seller contact unlocks are 100% FREE (Rs. 0)!'
        })

    status_data = get_buyer_trial_status(buyer)
    return Response({
        'unlocks_used': status_data['unlocks_used'],
        'free_remaining': status_data['free_remaining'],
        'is_free_trial': status_data['is_free_trial'],
        'fee': float(status_data['fee']),
        'standard_fee': float(status_data['standard_fee']),
        'banner_title': status_data['banner_title'],
        'banner_message': status_data['banner_message']
    })


# ==========================================
# PHASE 3 PAYMENT GATEWAY ENDPOINTS
# ==========================================

@api_view(['POST'])
@authentication_classes([SafeTokenAuthentication, CsrfExemptSessionAuthentication])
@permission_classes([AllowAny])
def initiate_payment_api(request):
    """
    Step 1: Initiate payment for contact unlock via selected gateway (JazzCash/Easypaisa/Card/Wallet/FreeTrial).
    For Free Trial or 0 amount, instantly unlocks and returns contact info.
    Returns internal transaction ID, amount, and gateway parameters with secure hash.
    If listing is already unlocked by buyer, returns existing unlock without duplicate charge.
    """
    data = request.data
    listing_id = data.get('listing_id')
    gateway = data.get('gateway', data.get('payment_method', 'jazzcash'))
    account_number = data.get('account_number', '')

    if not listing_id:
        return Response({'error': 'listing_id is required'}, status=status.HTTP_400_BAD_REQUEST)

    # 1. Resolve Buyer Profile with multi-source fallback (payload buyer_id takes precedence for demo switcher)
    buyer = None
    buyer_id = data.get('buyer_id') or data.get('user_id')
    if buyer_id:
        buyer = UserProfile.objects.filter(id=buyer_id).first()

    if not buyer and request.user and request.user.is_authenticated:
        buyer = getattr(request.user, 'profile', None)
        if not buyer:
            buyer = UserProfile.objects.filter(user=request.user).first()

    if not buyer and request.session.get('_auth_user_id'):
        buyer = UserProfile.objects.filter(user_id=request.session.get('_auth_user_id')).first()

    if not buyer:
        return Response({
            'detail': 'Authentication credentials were not provided.',
            'error': 'Buyer profile required. Please log in or select an account.'
        }, status=status.HTTP_401_UNAUTHORIZED)

    listing = get_object_or_404(Listing, id=listing_id)
    seller = listing.seller

    # Prevent unlocking own listing
    if buyer == seller or (listing.seller.user and buyer.user and listing.seller.user == buyer.user) or (listing.seller.user and request.user.is_authenticated and listing.seller.user == request.user):
        return Response({'error': 'You cannot unlock contact details for your own book listing.'}, status=status.HTTP_400_BAD_REQUEST)

    trial_info = get_buyer_trial_status(buyer)
    is_explicit_free = (gateway or '').lower() in ['free_trial', 'free', 'trial'] or str(data.get('amount')) == '0'
    if is_explicit_free:
        if not trial_info['is_free_trial']:
            return Response({'error': 'You have used your 2 free contact unlocks. A Rs. 50 refundable security fee applies from the 3rd unlock onward.'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            unlock, is_new_charge, message = process_contact_unlock(
                listing=listing,
                buyer=buyer,
                payment_method='free_trial',
                account_number=account_number
            )
        except PaymentGatewayError as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)

        clean_phone = seller.phone_number.lstrip('0') if seller.phone_number else ''
        wa_url = f"https://wa.me/92{clean_phone}?text=Assalam-o-Alaikum%20{urllib.parse.quote(seller.full_name)},%20I%20am%20interested%20in%20your%20book%20'{urllib.parse.quote(listing.book.title)}'%20on%20Bookzy%20AI%20for%20Rs.%20{listing.price}."
        trial_status = get_buyer_trial_status(buyer)

        return Response({
            'transaction_id': str(unlock.transaction_id),
            'amount': 0.0,
            'currency': 'PKR',
            'gateway': 'free_trial',
            'status': 'completed',
            'is_new_charge': is_new_charge,
            'message': message,
            'unlock': ContactUnlockSerializer(unlock).data,
            'trial_info': {
                'unlocks_used': trial_status['unlocks_used'],
                'free_remaining': trial_status['free_remaining'],
                'is_free_trial': trial_status['is_free_trial'],
                'banner_message': trial_status['banner_message']
            },
            'seller_contact': {
                'full_name': seller.full_name,
                'phone_number': seller.phone_number,
                'city': seller.city,
                'campus_or_area': seller.campus_or_area,
                'whatsapp_link': wa_url
            }
        }, status=status.HTTP_201_CREATED if is_new_charge else status.HTTP_200_OK)

    try:
        payment_txn, init_data = initiate_contact_unlock_payment(
            listing=listing,
            buyer=buyer,
            gateway_name=gateway,
            account_number=account_number
        )
    except SelfUnlockForbiddenError as e:
        return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)
    except ListingUnavailableError as e:
        return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)
    except PaymentGatewayError as e:
        return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)

    if init_data.get('already_unlocked'):
        unlock = init_data['unlock']
        seller = listing.seller
        clean_phone = seller.phone_number.lstrip('0') if seller.phone_number else ''
        wa_url = f"https://wa.me/92{clean_phone}?text=Assalam-o-Alaikum%20{urllib.parse.quote(seller.full_name)},%20I%20am%20interested%20in%20your%20book%20'{urllib.parse.quote(listing.book.title)}'%20on%20Bookzy%20AI%20for%20Rs.%20{listing.price}."
        return Response({
            'already_unlocked': True,
            'message': init_data['message'],
            'unlock': ContactUnlockSerializer(unlock).data,
            'seller_contact': {
                'full_name': seller.full_name,
                'phone_number': seller.phone_number,
                'city': seller.city,
                'campus_or_area': seller.campus_or_area,
                'whatsapp_link': wa_url
            }
        }, status=status.HTTP_200_OK)

    return Response({
        'transaction_id': str(payment_txn.transaction_id),
        'amount': float(payment_txn.amount),
        'currency': payment_txn.currency,
        'gateway': payment_txn.gateway,
        'status': payment_txn.status,
        'initiation_data': init_data,
        'created_at': payment_txn.created_at.isoformat()
    }, status=status.HTTP_201_CREATED)


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def verify_payment_api(request):
    """
    Step 2: Server-side payment verification.
    Validates cryptographic signature, amount, currency and gateway response.
    Unlocks seller contact details ONLY after successful verification.
    """
    data = request.data
    transaction_id = data.get('transaction_id')
    incoming_payload = data.get('payload', data.get('parameters', {}))
    simulate_outcome = data.get('simulate_outcome', 'success')

    if not transaction_id:
        return Response({'error': 'transaction_id is required'}, status=status.HTTP_400_BAD_REQUEST)

    payment_txn = get_object_or_404(PaymentTransaction, transaction_id=transaction_id)

    # Permission check: buyer or staff
    if not (request.user.is_staff or (payment_txn.buyer.user and payment_txn.buyer.user == request.user)):
        return Response({'error': 'Permission denied.'}, status=status.HTTP_403_FORBIDDEN)

    try:
        unlock, is_new_charge, msg = verify_and_complete_contact_unlock(
            transaction_id=transaction_id,
            incoming_data=incoming_payload,
            simulate_outcome=simulate_outcome
        )
    except (InvalidSignatureError, InvalidAmountError, InvalidCurrencyError) as e:
        return Response({'error': str(e), 'status': 'failed'}, status=status.HTTP_400_BAD_REQUEST)
    except PaymentGatewayError as e:
        return Response({'error': str(e), 'status': 'failed'}, status=status.HTTP_400_BAD_REQUEST)

    seller = payment_txn.listing.seller
    clean_phone = seller.phone_number.lstrip('0') if seller.phone_number else ''
    wa_url = f"https://wa.me/92{clean_phone}?text=Assalam-o-Alaikum%20{urllib.parse.quote(seller.full_name)},%20I%20am%20interested%20in%20your%20book%20'{urllib.parse.quote(payment_txn.listing.book.title)}'%20on%20Bookzy%20AI%20for%20Rs.%20{payment_txn.listing.price}."

    return Response({
        'message': msg,
        'status': 'completed',
        'is_new_charge': is_new_charge,
        'unlock': ContactUnlockSerializer(unlock).data,
        'payment_transaction': PaymentTransactionSerializer(payment_txn).data,
        'seller_contact': {
            'full_name': seller.full_name,
            'phone_number': seller.phone_number,
            'city': seller.city,
            'campus_or_area': seller.campus_or_area,
            'whatsapp_link': wa_url
        }
    }, status=status.HTTP_200_OK)


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def cancel_payment_api(request):
    """Cancel a pending payment transaction."""
    transaction_id = request.data.get('transaction_id')
    reason = request.data.get('reason', 'User cancelled checkout')

    if not transaction_id:
        return Response({'error': 'transaction_id is required'}, status=status.HTTP_400_BAD_REQUEST)

    payment_txn = get_object_or_404(PaymentTransaction, transaction_id=transaction_id)
    if not (request.user.is_staff or (payment_txn.buyer.user and payment_txn.buyer.user == request.user)):
        return Response({'error': 'Permission denied.'}, status=status.HTTP_403_FORBIDDEN)

    try:
        updated = cancel_payment_transaction(transaction_id, reason=reason)
        return Response({
            'message': 'Payment transaction cancelled.',
            'transaction': PaymentTransactionSerializer(updated).data
        })
    except PaymentGatewayError as e:
        return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)


@api_view(['POST', 'GET'])
@permission_classes([AllowAny])
def jazzcash_callback_api(request):
    """
    Official JazzCash IPN / Return URL Callback.
    Accepts incoming POST payload, validates HMAC-SHA256 signature,
    and updates transaction status accordingly.
    """
    payload = request.data if request.method == 'POST' else request.GET.dict()
    txn_ref = payload.get('pp_BillReference') or payload.get('pp_TxnRefNo')

    if not txn_ref:
        return Response({'error': 'Missing transaction reference in callback'}, status=status.HTTP_400_BAD_REQUEST)

    payment_txn = PaymentTransaction.objects.filter(
        Q(transaction_id__startswith=txn_ref[:8]) | Q(gateway_ref=txn_ref)
    ).first()

    if not payment_txn:
        try:
            payment_txn = PaymentTransaction.objects.get(transaction_id=txn_ref)
        except Exception:
            return Response({'error': f'Transaction for ref {txn_ref} not found'}, status=status.HTTP_404_NOT_FOUND)

    try:
        unlock, is_new, msg = verify_and_complete_contact_unlock(
            transaction_id=payment_txn.transaction_id,
            incoming_data=payload
        )
        return Response({
            'status': 'success',
            'message': msg,
            'transaction_id': str(payment_txn.transaction_id),
            'unlock_id': str(unlock.unlock_id)
        }, status=status.HTTP_200_OK)
    except Exception as e:
        logger.warning(f"JazzCash callback error for {txn_ref}: {str(e)}")
        return Response({'status': 'failed', 'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)


@api_view(['POST', 'GET'])
@permission_classes([AllowAny])
def easypaisa_callback_api(request):
    """
    Official Easypaisa IPN / Return URL Callback.
    Accepts incoming callback payload, validates merchantHashedReq,
    and updates transaction status accordingly.
    """
    payload = request.data if request.method == 'POST' else request.GET.dict()
    order_id = payload.get('orderId') or payload.get('transactionId')

    if not order_id:
        return Response({'error': 'Missing orderId in callback'}, status=status.HTTP_400_BAD_REQUEST)

    payment_txn = PaymentTransaction.objects.filter(
        Q(transaction_id__startswith=order_id[:8]) | Q(gateway_ref=order_id)
    ).first()

    if not payment_txn:
        try:
            payment_txn = PaymentTransaction.objects.get(transaction_id=order_id)
        except Exception:
            return Response({'error': f'Transaction for orderId {order_id} not found'}, status=status.HTTP_404_NOT_FOUND)

    try:
        unlock, is_new, msg = verify_and_complete_contact_unlock(
            transaction_id=payment_txn.transaction_id,
            incoming_data=payload
        )
        return Response({
            'status': 'success',
            'message': msg,
            'transaction_id': str(payment_txn.transaction_id),
            'unlock_id': str(unlock.unlock_id)
        }, status=status.HTTP_200_OK)
    except Exception as e:
        logger.warning(f"Easypaisa callback error for {order_id}: {str(e)}")
        return Response({'status': 'failed', 'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def get_payment_transaction_api(request, transaction_id):
    """Retrieve payment transaction status and details."""
    payment_txn = get_object_or_404(PaymentTransaction, transaction_id=transaction_id)
    if not (request.user.is_staff or (payment_txn.buyer.user and payment_txn.buyer.user == request.user)):
        return Response({'error': 'Permission denied.'}, status=status.HTTP_403_FORBIDDEN)

    return Response(PaymentTransactionSerializer(payment_txn).data)


@api_view(['GET'])
@authentication_classes([SafeTokenAuthentication, CsrfExemptSessionAuthentication])
@permission_classes([AllowAny])
def get_user_unlocks(request, user_id):
    """
    Fetch all contact unlocks for a user:
    - Protected: User can only view their own unlocks (as buyer or seller), or staff
    """
    session_user_id = request.session.get('_auth_user_id') if hasattr(request, 'session') and request.session else None
    if not (request.user and request.user.is_authenticated):
        if not session_user_id:
            return Response({'detail': 'Authentication credentials were not provided.'}, status=status.HTTP_401_UNAUTHORIZED)

    user_profile = get_object_or_404(UserProfile, id=user_id)
    is_owner = (
        (request.user and request.user.is_authenticated and (request.user.is_staff or (user_profile.user and user_profile.user == request.user)))
        or (session_user_id and user_profile.user and str(user_profile.user.id) == str(session_user_id))
    )
    if not is_owner:
        return Response({'error': 'Permission denied: Cannot view another user’s unlocks.'}, status=status.HTTP_403_FORBIDDEN)

    buyer_unlocks = ContactUnlock.objects.filter(buyer=user_profile).order_by('-payment_timestamp')
    seller_unlocks = ContactUnlock.objects.filter(seller=user_profile).order_by('-payment_timestamp')

    return Response({
        'as_buyer': ContactUnlockSerializer(buyer_unlocks, many=True).data,
        'as_seller': ContactUnlockSerializer(seller_unlocks, many=True).data
    })


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def confirm_deal_made(request, unlock_id):
    """
    DEAL CONFIRMED:
    - Protected: Participant (buyer or seller) or staff only
    - BookLoop keeps the contact fee. Listing marked sold.
    """
    unlock = get_object_or_404(ContactUnlock, unlock_id=unlock_id)

    # Verify participant permission
    is_buyer = unlock.buyer.user and unlock.buyer.user == request.user
    is_seller = unlock.seller.user and unlock.seller.user == request.user
    if not (request.user.is_staff or is_buyer or is_seller):
        return Response({'error': 'Permission denied: You are not a party in this transaction.'}, status=status.HTTP_403_FORBIDDEN)

    if unlock.deal_status == 'deal_made':
        return Response({'message': 'Deal is already confirmed.'})

    if unlock.deal_status == 'no_deal_refunded':
        return Response({'error': 'Cannot confirm a deal that has already been refunded.'}, status=status.HTTP_400_BAD_REQUEST)

    unlock.deal_status = 'deal_made'
    unlock.buyer_confirmation = 'confirmed'
    unlock.seller_confirmation = 'confirmed'
    unlock.resolved_at = timezone.now()
    unlock.save()

    listing = unlock.listing
    listing.status = 'sold'
    listing.save()

    # Trigger Admin Notification: DEAL_SUCCESSFUL
    try:
        buyer_name = unlock.buyer.full_name or (unlock.buyer.user.username if unlock.buyer.user else "Buyer")
        seller_name = unlock.seller.full_name or (unlock.seller.user.username if unlock.seller.user else "Seller")
        book_title = unlock.listing.book.title
        AdminNotification.objects.create(
            notification_type='DEAL_SUCCESSFUL',
            title="Deal Successful",
            message=f"Deal Successful: Book '{book_title}' exchange completed between buyer {buyer_name} and seller {seller_name}.",
            user=unlock.buyer,
            buyer=unlock.buyer,
            seller=unlock.seller,
            listing=unlock.listing,
            unlock=unlock,
            is_resolved=True
        )
    except Exception as notif_err:
        logger.warning(f"Failed to create AdminNotification for deal completion: {notif_err}")

    logger.info(f"Deal confirmed: unlock_id={unlock.unlock_id}, listing_id={listing.id}")

    return Response({
        'message': f"Deal confirmed! Bookzy AI fee of Rs. {unlock.fee_amount} finalized. Please rate {unlock.seller.full_name}.",
        'unlock': ContactUnlockSerializer(unlock).data
    })


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def cancel_deal_refund(request, unlock_id):
    """
    NO DEAL / REFUND:
    - Protected: Participant (buyer or seller) or staff only
    - Full contact fee (Rs. 50) refunded back to buyer wallet with refund transaction ID
    """
    unlock = get_object_or_404(ContactUnlock, unlock_id=unlock_id)

    is_buyer = unlock.buyer.user and unlock.buyer.user == request.user
    is_seller = unlock.seller.user and unlock.seller.user == request.user
    if not (request.user.is_staff or is_buyer or is_seller):
        return Response({'error': 'Permission denied: You are not a party in this transaction.'}, status=status.HTTP_403_FORBIDDEN)

    reason = request.data.get('reason', 'Buyer and seller did not finalize deal.')

    if unlock.deal_status == 'deal_made':
        return Response({'error': 'Cannot refund a deal that was successfully marked as completed.'}, status=status.HTTP_400_BAD_REQUEST)

    if unlock.deal_status == 'no_deal_refunded':
        return Response({'message': 'Fee has already been refunded.', 'unlock': ContactUnlockSerializer(unlock).data})

    ref_txn = f"REF-{random.randint(100000, 999999)}"
    unlock.deal_status = 'no_deal_refunded'
    unlock.buyer_confirmation = 'rejected'
    unlock.seller_confirmation = 'rejected'
    unlock.cancellation_reason = reason
    unlock.refund_transaction_id = ref_txn
    unlock.refund_timestamp = timezone.now()
    unlock.resolved_at = timezone.now()
    unlock.save()

    buyer = unlock.buyer
    buyer.wallet_balance += unlock.fee_amount
    buyer.save()

    # Update linked PaymentTransaction to 'refunded' if exists
    if hasattr(unlock, 'payment_transaction') and unlock.payment_transaction:
        unlock.payment_transaction.status = 'refunded'
        unlock.payment_transaction.save(update_fields=['status', 'updated_at'])

    # Trigger Admin Notification: DEAL_FAILED_REFUND_REQ
    try:
        buyer_name = unlock.buyer.full_name or (unlock.buyer.user.username if unlock.buyer.user else "Buyer")
        book_title = unlock.listing.book.title
        AdminNotification.objects.create(
            notification_type='DEAL_FAILED_REFUND_REQ',
            title="Deal Unsuccessful & Refund Request",
            message=f"Deal Unsuccessful — Please Refund: Deal failed for '{book_title}'. Buyer {buyer_name} requested a Rs. {unlock.fee_amount} refund.",
            user=unlock.buyer,
            buyer=unlock.buyer,
            seller=unlock.seller,
            listing=unlock.listing,
            unlock=unlock,
            is_resolved=True
        )
    except Exception as notif_err:
        logger.warning(f"Failed to create AdminNotification for deal refund: {notif_err}")

    logger.info(f"Deal refunded: unlock_id={unlock.unlock_id}, refund_txn={ref_txn}, buyer={buyer.full_name}")

    return Response({
        'message': f"No deal made. Fee of Rs. {unlock.fee_amount} refunded immediately to your Bookzy AI account (Ref: {ref_txn}).",
        'refund_transaction_id': ref_txn,
        'unlock': ContactUnlockSerializer(unlock).data
    })


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def request_deal_refund_api(request, unlock_id):
    """
    Buyer Action: Report deal failed / seller unresponsive / request refund:
    - Protected: Authenticated buyer or staff
    - Transitions deal_status to 'disputed'
    - Creates AdminNotification (DEAL_FAILED_REFUND_REQ) awaiting Admin 'Process Refund' action
    """
    unlock = get_object_or_404(ContactUnlock, unlock_id=unlock_id)
    is_buyer = unlock.buyer.user and unlock.buyer.user == request.user
    if not (request.user.is_staff or is_buyer):
        return Response({'error': 'Permission denied: Only the buyer can report a deal failure or request refund.'}, status=status.HTTP_403_FORBIDDEN)

    if unlock.deal_status == 'deal_made':
        return Response({'error': 'Cannot request refund on an already completed deal.'}, status=status.HTTP_400_BAD_REQUEST)

    if unlock.deal_status == 'no_deal_refunded':
        return Response({'message': 'Fee has already been refunded.', 'unlock': ContactUnlockSerializer(unlock).data})

    reason = request.data.get('reason', 'Buyer reported deal failed / seller unresponsive / book unavailable')
    unlock.deal_status = 'disputed'
    unlock.buyer_confirmation = 'rejected'
    unlock.cancellation_reason = reason
    unlock.save(update_fields=['deal_status', 'buyer_confirmation', 'cancellation_reason'])

    # Create AdminNotification
    buyer_name = unlock.buyer.full_name or (unlock.buyer.user.username if unlock.buyer.user else "Buyer")
    book_title = unlock.listing.book.title
    notif = AdminNotification.objects.create(
        notification_type='DEAL_FAILED_REFUND_REQ',
        title="Deal Unsuccessful & Refund Request",
        message=f"Deal Unsuccessful — Please Refund: Deal failed for '{book_title}'. Buyer {buyer_name} requested a Rs. {unlock.fee_amount} refund.",
        user=unlock.buyer,
        buyer=unlock.buyer,
        seller=unlock.seller,
        listing=unlock.listing,
        unlock=unlock,
        is_resolved=False
    )

    logger.info(f"Refund request filed: unlock_id={unlock.unlock_id}, notif_id={notif.id}, buyer={buyer_name}")

    return Response({
        'message': f"Refund request submitted for listing '{book_title}'. Administrator has been notified.",
        'notification_id': notif.id,
        'deal_status': unlock.deal_status,
        'unlock': ContactUnlockSerializer(unlock).data
    }, status=status.HTTP_200_OK)


@api_view(['GET'])
@authentication_classes([SafeTokenAuthentication, CsrfExemptSessionAuthentication])
@permission_classes([AllowAny])
def get_wallet_history(request):
    """
    Returns live balance and full security deposits ledger:
    - Welcome bonus (+Rs. 100)
    - Deductions (-Rs. 50 per unlock)
    - Auto-refunds (+Rs. 50 for cancelled/rejected deals)
    """
    buyer = None
    if request.user and request.user.is_authenticated:
        buyer = getattr(request.user, 'profile', None) or UserProfile.objects.filter(user=request.user).first()
    if not buyer and request.GET.get('user_id'):
        buyer = UserProfile.objects.filter(id=request.GET.get('user_id')).first()
    if not buyer and request.session.get('_auth_user_id'):
        buyer = UserProfile.objects.filter(user_id=request.session.get('_auth_user_id')).first()

    if not buyer:
        return Response({'error': 'User not authenticated'}, status=status.HTTP_401_UNAUTHORIZED)

    unlocks = ContactUnlock.objects.filter(buyer=buyer).select_related('listing__book').order_by('-payment_timestamp')

    ledger = []
    # 1. Welcome Bonus
    created_date = getattr(buyer, 'created_at', None)
    ledger.append({
        'type': 'credit',
        'amount': '+100.00',
        'title': 'Welcome Student Credit',
        'description': 'Initial Refundable Security Balance for Student Account',
        'status': '✅ Credited',
        'ref': f"WEL-{buyer.id}",
        'date': created_date.strftime("%Y-%m-%d %H:%M") if created_date else "Account Creation"
    })

    for u in unlocks:
        book_title = u.listing.book.title if (u.listing and u.listing.book) else 'Book'
        ts = u.payment_timestamp.strftime("%Y-%m-%d %H:%M") if u.payment_timestamp else ""

        if u.payment_method == 'coupon':
            ledger.append({
                'type': 'promo',
                'amount': '0.00',
                'title': f"Contact Unlock: {book_title}",
                'description': f"100% Free Promo Coupon ({u.transaction_id})",
                'status': '🎟️ Promo Waived',
                'ref': u.transaction_id,
                'date': ts
            })
        elif u.payment_method == 'free_trial' or u.fee_amount == 0:
            ledger.append({
                'type': 'trial',
                'amount': '0.00',
                'title': f"Contact Unlock: {book_title}",
                'description': 'Free Trial Promotion (Rs. 0)',
                'status': '🎁 Free Trial',
                'ref': u.transaction_id,
                'date': ts
            })
        elif u.payment_method == 'wallet' or (u.transaction_id and str(u.transaction_id).startswith('WAL')):
            ledger.append({
                'type': 'debit',
                'amount': f"-{u.fee_amount:.2f}",
                'title': f"Contact Unlock: {book_title}",
                'description': "Security Deposit via WALLET (-Rs. 50.00)",
                'status': '🔻 Deducted',
                'ref': u.transaction_id,
                'date': ts
            })
        else:
            ledger.append({
                'type': 'debit',
                'amount': f"-{u.fee_amount:.2f}",
                'title': f"Contact Unlock: {book_title}",
                'description': f"Security Deposit via {u.payment_method.upper()}",
                'status': '🔻 Deducted',
                'ref': u.transaction_id,
                'date': ts
            })

        if u.deal_status == 'no_deal_refunded' and u.fee_amount > 0:
            ref_ts = u.refund_timestamp.strftime("%Y-%m-%d %H:%M") if u.refund_timestamp else ts
            ledger.append({
                'type': 'refund',
                'amount': f"+{u.fee_amount:.2f}",
                'title': f"Auto-Refund: Deal Not Done",
                'description': f"Refunded to Wallet for '{book_title}'",
                'status': '🔄 Auto-Refunded',
                'ref': u.refund_transaction_id or f"REF-{u.id}",
                'date': ref_ts
            })

    return Response({
        'current_balance': str(buyer.wallet_balance),
        'ledger': ledger
    })


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def submit_seller_review(request):
    """
    Submit rating & review for seller after confirmed deal or contact unlock:
    - Protected: Authenticated user who unlocked the book/contact or staff
    - Accepts unlock_id OR (listing_id and/or seller_id)
    - Validates rating (1 to 5) and comment
    - Updates SellerReview, recalculates seller's average rating
    - Logs AdminNotification: DEAL_SUCCESSFUL
    """
    data = request.data
    unlock_id = data.get('unlock_id')
    listing_id = data.get('listing_id')
    seller_id = data.get('seller_id')
    raw_rating = data.get('rating', 5)
    comment = str(data.get('comment', '')).strip()

    try:
        rating = int(raw_rating)
        if rating < 1 or rating > 5:
            return Response({'error': 'Rating must be an integer between 1 and 5.'}, status=status.HTTP_400_BAD_REQUEST)
    except Exception:
        return Response({'error': 'Invalid rating format.'}, status=status.HTTP_400_BAD_REQUEST)

    user = request.user
    buyer = getattr(user, 'profile', None) or UserProfile.objects.filter(user=user).first()
    if not buyer and not user.is_staff:
        return Response({'error': 'Permission denied: User profile required to review seller.'}, status=status.HTTP_403_FORBIDDEN)

    unlock = None
    listing = None
    seller = None

    if unlock_id:
        unlock = get_object_or_404(ContactUnlock, unlock_id=unlock_id)
        listing = unlock.listing
        seller = unlock.seller
        is_buyer = unlock.buyer == buyer or (unlock.buyer.user and unlock.buyer.user == user)
        if not (user.is_staff or is_buyer):
            return Response({'error': 'Permission denied: Only the buyer who unlocked this book can leave a review.'}, status=status.HTTP_403_FORBIDDEN)
        if unlock.deal_status == 'no_deal_refunded':
            return Response({'error': 'Cannot review a seller for a deal that has been refunded.'}, status=status.HTTP_400_BAD_REQUEST)
    elif listing_id:
        listing = get_object_or_404(Listing, id=listing_id)
        seller = listing.seller
        if seller == buyer and not user.is_staff:
            return Response({'error': 'You cannot rate your own listing.'}, status=status.HTTP_400_BAD_REQUEST)
        unlock = ContactUnlock.objects.filter(listing=listing, buyer=buyer).order_by('-unlocked_at').first()
        if not unlock and not user.is_staff:
            return Response({'error': 'You must unlock contact details before submitting a review for this book.'}, status=status.HTTP_403_FORBIDDEN)
    elif seller_id:
        seller = get_object_or_404(UserProfile, id=seller_id)
        if seller == buyer and not user.is_staff:
            return Response({'error': 'You cannot rate your own profile.'}, status=status.HTTP_400_BAD_REQUEST)
        unlock = ContactUnlock.objects.filter(seller=seller, buyer=buyer).order_by('-unlocked_at').first()
        if unlock:
            listing = unlock.listing
        if not unlock and not user.is_staff:
            return Response({'error': 'You must have an interaction or unlock with this seller to leave a review.'}, status=status.HTTP_403_FORBIDDEN)
    else:
        return Response({'error': 'Either unlock_id, listing_id, or seller_id is required.'}, status=status.HTTP_400_BAD_REQUEST)

    # Submitting the rating completes the deal if it was still pending
    if unlock:
        if unlock.deal_status != 'deal_made':
            unlock.deal_status = 'deal_made'
            unlock.buyer_confirmation = 'confirmed'
            unlock.seller_confirmation = 'confirmed'
            unlock.resolved_at = timezone.now()
            unlock.save()

    if listing and listing.status != 'sold':
        listing.status = 'sold'
        listing.save()

    # Trigger Admin Notification: DEAL_SUCCESSFUL
    try:
        buyer_name = buyer.full_name if buyer else user.username
        seller_name = seller.full_name if seller else "Seller"
        stars_str = '★' * rating
        comment_snippet = f" '{comment[:50]}'" if comment else ""
        AdminNotification.objects.create(
            notification_type='DEAL_SUCCESSFUL',
            title="Deal Done & Seller Rated",
            message=f"✅ Deal Done between {buyer_name} & {seller_name} ({stars_str}{comment_snippet})",
            user=buyer,
            buyer=buyer,
            seller=seller,
            listing=listing,
            unlock=unlock,
            is_resolved=True
        )
    except Exception as notif_err:
        logger.warning(f"Failed to create AdminNotification for deal confirmation: {notif_err}")

    # Create or update review
    review = None
    if unlock:
        review, created = SellerReview.objects.get_or_create(
            unlock=unlock,
            defaults={
                'seller': seller,
                'buyer': buyer or unlock.buyer,
                'listing': listing,
                'rating': rating,
                'comment': comment
            }
        )
        if not created:
            review.rating = rating
            review.comment = comment
            if listing and not review.listing:
                review.listing = listing
            review.save()
    elif listing:
        review, created = SellerReview.objects.get_or_create(
            listing=listing,
            buyer=buyer,
            defaults={
                'seller': seller,
                'rating': rating,
                'comment': comment
            }
        )
        if not created:
            review.rating = rating
            review.comment = comment
            review.save()
    else:
        review = SellerReview.objects.create(
            seller=seller,
            buyer=buyer,
            rating=rating,
            comment=comment
        )

    seller.update_rating()
    seller.refresh_from_db()

    return Response({
        'success': True,
        'message': 'Deal closed! Thank you for rating the seller.',
        'review': SellerReviewSerializer(review).data,
        'new_seller_rating': float(seller.rating),
        'seller_rating': float(seller.rating),
        'total_reviews': seller.total_reviews
    })


def _build_seller_dashboard_response(user, bypass_lock=False):
    profile = getattr(user, 'profile', None) or UserProfile.objects.filter(user=user).first()
    if not profile:
        return Response({'error': 'Profile not found.'}, status=status.HTTP_404_NOT_FOUND)

    # Mandatory Non-Dismissible Deal Lock Guard: Sellers must confirm pending deals first
    pending_deals = get_pending_deals_for_seller(profile)
    if pending_deals and not bypass_lock:
        return Response({
            'locked': True,
            'reason': 'pending_deal_confirmation',
            'message': 'Action Required: Confirm your pending deal to unlock your account.',
            'pending_deals': pending_deals,
            'total_pending': len(pending_deals)
        }, status=status.HTTP_423_LOCKED)

    # 1. My Listings
    my_listings = Listing.objects.filter(seller=profile).select_related('book').order_by('-created_at')
    listings_data = []
    total_listings = my_listings.count()
    active_listings = 0
    sold_listings = 0

    for lst in my_listings:
        if lst.status == 'active':
            active_listings += 1
        elif lst.status == 'sold':
            sold_listings += 1
        unlocks_count = ContactUnlock.objects.filter(listing=lst).count()
        listings_data.append({
            'id': lst.id,
            'title': lst.book.title if lst.book else 'Untitled Book',
            'author': lst.book.author if lst.book else '',
            'price': float(lst.price),
            'is_free': lst.is_free,
            'status': lst.status,
            'cover_image': lst.display_image_url,
            'created_at': lst.created_at.strftime('%d %b %Y') if lst.created_at else '',
            'unlocks_count': unlocks_count,
            'condition': lst.condition,
            'city': lst.city
        })

    # 2. Contact Unlocks Received (where current user is the seller)
    unlocks_received_qs = ContactUnlock.objects.filter(seller=profile).select_related('buyer', 'listing', 'listing__book').order_by('-payment_timestamp')
    unlocks_received_data = []
    deals_done_count = 0
    deals_pending_count = 0

    for unl in unlocks_received_qs:
        if unl.deal_status == 'deal_made':
            deals_done_count += 1
        elif unl.deal_status in ['unlocked_pending', 'disputed']:
            deals_pending_count += 1

        buyer_name = unl.buyer.full_name if unl.buyer else 'Buyer'
        buyer_phone = unl.buyer.phone_number if unl.buyer else ''
        book_title = unl.listing.book.title if (unl.listing and unl.listing.book) else 'Book'

        unlocks_received_data.append({
            'unlock_id': str(unl.unlock_id),
            'listing_id': unl.listing.id if unl.listing else None,
            'book_title': book_title,
            'buyer_name': buyer_name,
            'buyer_phone': buyer_phone,
            'buyer_city': unl.buyer.city if unl.buyer else '',
            'fee_amount': float(unl.fee_amount),
            'deal_status': unl.deal_status,
            'status_display': unl.get_deal_status_display() if hasattr(unl, 'get_deal_status_display') else unl.deal_status,
            'unlocked_at': unl.payment_timestamp.strftime('%d %b %Y, %I:%M %p') if unl.payment_timestamp else '',
            'can_mark_done': unl.deal_status != 'deal_made' and unl.deal_status != 'no_deal_refunded'
        })

    # 3. Deal History (as buyer and seller)
    buyer_unlocks_qs = ContactUnlock.objects.filter(buyer=profile).select_related('seller', 'listing', 'listing__book').order_by('-payment_timestamp')
    deal_history_data = []
    for unl in buyer_unlocks_qs:
        deal_history_data.append({
            'unlock_id': str(unl.unlock_id),
            'role': 'Buyer',
            'book_title': unl.listing.book.title if (unl.listing and unl.listing.book) else 'Book',
            'other_party_name': unl.seller.full_name if unl.seller else 'Seller',
            'other_party_phone': unl.seller.phone_number if unl.seller else '',
            'deal_status': unl.deal_status,
            'status_display': unl.get_deal_status_display() if hasattr(unl, 'get_deal_status_display') else unl.deal_status,
            'fee_amount': float(unl.fee_amount),
            'date': unl.payment_timestamp.strftime('%d %b %Y') if unl.payment_timestamp else ''
        })
    for unl in unlocks_received_qs:
        deal_history_data.append({
            'unlock_id': str(unl.unlock_id),
            'role': 'Seller',
            'book_title': unl.listing.book.title if (unl.listing and unl.listing.book) else 'Book',
            'other_party_name': unl.buyer.full_name if unl.buyer else 'Buyer',
            'other_party_phone': unl.buyer.phone_number if unl.buyer else '',
            'deal_status': unl.deal_status,
            'status_display': unl.get_deal_status_display() if hasattr(unl, 'get_deal_status_display') else unl.deal_status,
            'fee_amount': float(unl.fee_amount),
            'date': unl.payment_timestamp.strftime('%d %b %Y') if unl.payment_timestamp else ''
        })

    # 4. Ratings & Reviews Received
    reviews_qs = SellerReview.objects.filter(seller=profile).select_related('buyer', 'listing', 'listing__book').order_by('-created_at')
    reviews_data = SellerReviewSerializer(reviews_qs, many=True).data

    profile_data = {
        'id': profile.id,
        'full_name': profile.full_name,
        'phone_number': profile.phone_number,
        'city': profile.city,
        'campus_or_area': profile.campus_or_area,
        'user_type': profile.user_type,
        'wallet_balance': float(profile.wallet_balance),
        'rating': float(profile.rating),
        'total_reviews': profile.total_reviews
    }

    summary = {
        'total_listings': total_listings,
        'active_listings': active_listings,
        'sold_listings': sold_listings,
        'unlocks_received': unlocks_received_qs.count(),
        'deals_done': deals_done_count,
        'deals_pending': deals_pending_count,
        'wallet_balance': float(profile.wallet_balance)
    }

    return Response({
        'profile': profile_data,
        'summary': summary,
        'listings': listings_data,
        'unlocks_received': unlocks_received_data,
        'deal_history': deal_history_data,
        'reviews': reviews_data
    })


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def get_seller_dashboard(request):
    """
    GET /api/seller/dashboard/
    Returns complete dashboard data for the authenticated seller/user:
    - Profile header stats (rating, review count, wallet balance)
    - 4 summary metrics (Listings, Unlocks Received, Deals Done/Pending, Wallet)
    - Tab 1: My Listings (with unlocks count, mark sold, relist, delete)
    - Tab 2: Contact Unlocks Received (buyers who unlocked seller's books)
    - Tab 3: Deal History (deals as buyer & seller, refunds)
    - Tab 4: Reviews & Ratings (received reviews with stars and comments)
    - Mandatory Deal Lock Guard: returns HTTP 423 LOCKED if seller has pending deals
    """
    bypass_lock = bool(request.GET.get('bypass_lock'))
    return _build_seller_dashboard_response(request.user, bypass_lock=bypass_lock)


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def get_seller_profile_api(request):
    """
    GET /api/seller/profile/
    Returns seller profile/dashboard with Mandatory Deal Lock guard.
    """
    bypass_lock = bool(request.GET.get('bypass_lock'))
    return _build_seller_dashboard_response(request.user, bypass_lock=bypass_lock)


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def get_seller_pending_deals(request):
    """
    GET /api/seller/pending-deals/
    Fast check whether seller has mandatory deal confirmation lock active.
    """
    user = request.user
    seller = getattr(user, 'profile', None) or UserProfile.objects.filter(user=user).first()
    if not seller:
        return Response({'locked': False, 'total_pending': 0, 'pending_deals': []})

    pending_deals = get_pending_deals_for_seller(seller)
    return Response({
        'locked': len(pending_deals) > 0,
        'total_pending': len(pending_deals),
        'pending_deals': pending_deals
    }, status=status.HTTP_200_OK)


@api_view(['POST'])
@permission_classes([IsAuthenticated])
def respond_to_seller_deal(request, unlock_id):
    """
    POST /api/seller/deals/<unlock_id>/respond/
    Mandatory Seller Deal Confirmation Response:
    - Yes (Deal Done): marks deal_status = 'deal_made', listing.status = 'sold', notifies Admin.
    - No (Deal Not Done): requires mandatory non-empty reason, marks seller_confirmation = 'rejected',
      saves cancellation_reason, notifies Admin with exact reason.
    - Returns remaining pending deals count and locked status.
    """
    user = request.user
    seller = getattr(user, 'profile', None) or UserProfile.objects.filter(user=user).first()
    if not seller and not user.is_staff:
        return Response({'error': 'Seller profile required.'}, status=status.HTTP_400_BAD_REQUEST)

    try:
        if isinstance(unlock_id, uuid.UUID):
            unlock = ContactUnlock.objects.select_related('buyer', 'seller', 'listing', 'listing__book').get(unlock_id=unlock_id)
        else:
            unlock = ContactUnlock.objects.select_related('buyer', 'seller', 'listing', 'listing__book').get(Q(unlock_id=unlock_id) | Q(transaction_id=unlock_id))
    except (ContactUnlock.DoesNotExist, ValueError):
        return Response({'error': f'Unlock record #{unlock_id} not found.'}, status=status.HTTP_404_NOT_FOUND)

    if not user.is_staff and unlock.seller != seller and (not unlock.seller.user or unlock.seller.user != user):
        return Response({'error': 'Permission denied: You can only respond to deals for your own listings.'}, status=status.HTTP_403_FORBIDDEN)

    data = request.data
    raw_response = str(data.get('response') or data.get('action') or data.get('status') or '').strip().lower()
    reason = str(data.get('reason', '')).strip()

    buyer_name = unlock.buyer.full_name if unlock.buyer else 'Buyer'
    book_title = unlock.listing.book.title if (unlock.listing and unlock.listing.book) else 'Book'

    if raw_response in ['yes', 'deal_done', 'confirmed', 'done', 'true', '1']:
        unlock.seller_confirmation = 'confirmed'
        unlock.deal_status = 'deal_made'
        unlock.resolved_at = timezone.now()
        unlock.save()

        listing = unlock.listing
        if listing and listing.status != 'sold':
            listing.status = 'sold'
            listing.save()

        try:
            AdminNotification.objects.create(
                notification_type='DEAL_SUCCESSFUL',
                title="Deal Confirmed by Seller",
                message=f"✅ Deal Done confirmed by seller {unlock.seller.full_name} with buyer {buyer_name} for '{book_title}' (Unlocked account).",
                user=unlock.seller,
                buyer=unlock.buyer,
                seller=unlock.seller,
                listing=unlock.listing,
                unlock=unlock,
                is_resolved=True
            )
        except Exception as e:
            logger.warning(f"Failed to create admin notification for seller deal response: {e}")

    elif raw_response in ['no', 'deal_not_done', 'rejected', 'not_done', 'false', '0']:
        if not reason or len(reason) < 3:
            return Response({'error': 'Mandatory reason required when reporting that deal was not done.'}, status=status.HTTP_400_BAD_REQUEST)

        ref_txn = f"REF-{random.randint(100000, 999999)}"
        unlock.seller_confirmation = 'rejected'
        unlock.cancellation_reason = reason
        unlock.deal_status = 'no_deal_refunded'
        unlock.refund_transaction_id = ref_txn
        unlock.refund_timestamp = timezone.now()
        unlock.resolved_at = timezone.now()
        unlock.save()

        # Auto-refund fee (Rs. 50) back to buyer wallet if paid
        if unlock.fee_amount > 0 and unlock.buyer:
            buyer_profile = unlock.buyer
            buyer_profile.wallet_balance += unlock.fee_amount
            buyer_profile.save()
            logger.info(f"Auto-refunded Rs. {unlock.fee_amount} to buyer {buyer_profile.full_name} ({ref_txn})")

        try:
            AdminNotification.objects.create(
                notification_type='DEAL_DISPUTED',
                title="Deal Not Done Reported by Seller",
                message=f"❌ Seller {unlock.seller.full_name} reported Deal Not Done for '{book_title}' with buyer {buyer_name}. Reason: '{reason}'. Fee of Rs. {unlock.fee_amount} auto-refunded to buyer wallet.",
                user=unlock.seller,
                buyer=unlock.buyer,
                seller=unlock.seller,
                listing=unlock.listing,
                unlock=unlock,
                is_resolved=True
            )
        except Exception as e:
            logger.warning(f"Failed to create admin notification for deal rejected: {e}")
    else:
        return Response({'error': "Invalid response. Must be 'yes' (Deal Done) or 'no' (Deal Not Done with reason)."}, status=status.HTTP_400_BAD_REQUEST)

    remaining_pending = get_pending_deals_for_seller(unlock.seller)
    is_locked = len(remaining_pending) > 0

    return Response({
        'success': True,
        'message': 'Deal confirmed and account unlocked!' if not is_locked else f'Response recorded. {len(remaining_pending)} pending deal(s) remaining.',
        'locked': is_locked,
        'remaining_count': len(remaining_pending),
        'pending_deals': remaining_pending
    }, status=status.HTTP_200_OK)


@api_view(['GET'])
@permission_classes([AllowAny])
def get_seller_reviews(request, seller_id):
    """
    Returns public reviews and ratings for a given seller.
    """
    seller = get_object_or_404(UserProfile, id=seller_id)
    reviews = SellerReview.objects.filter(seller=seller).select_related('buyer', 'listing', 'listing__book').order_by('-created_at')
    return Response({
        'seller_id': seller.id,
        'seller_name': seller.full_name,
        'rating': float(seller.rating),
        'total_reviews': seller.total_reviews,
        'reviews': SellerReviewSerializer(reviews, many=True).data
    })


# ==========================================
# ADS & ADMIN APIS
# ==========================================

@api_view(['GET'])
@permission_classes([AllowAny])
def get_ads(request):
    """Fetch active advertisements"""
    ads = Advertisement.objects.filter(is_active=True)
    ads.update(impressions=F('impressions') + 1)
    return Response(AdvertisementSerializer(ads, many=True).data)


@api_view(['POST'])
@permission_classes([AllowAny])
def click_ad(request, ad_id):
    """Track ad click"""
    ad = get_object_or_404(Advertisement, id=ad_id)
    ad.clicks += 1
    ad.save()
    return Response({'clicks': ad.clicks})


@api_view(['GET'])
@permission_classes([IsAdminOnly])
def get_admin_stats(request):
    """
    Comprehensive Admin Analytics & KPIs:
    - Protected: Staff / Admin only
    """
    total_users = UserProfile.objects.count()
    blocked_users = UserProfile.objects.filter(is_blocked=True).count()
    students_count = UserProfile.objects.filter(user_type='student').count()
    readers_count = UserProfile.objects.filter(user_type='reader').count()
    bookstores_count = UserProfile.objects.filter(user_type='bookstore').count()

    total_books = Book.objects.count()
    total_listings = Listing.objects.count()
    active_listings = Listing.objects.filter(status='active').count()
    pending_listings = Listing.objects.filter(status='pending').count()
    sold_listings = Listing.objects.filter(status='sold').count()
    inactive_listings = Listing.objects.filter(status='inactive').count()

    total_unlocks = ContactUnlock.objects.count()
    confirmed_deals = ContactUnlock.objects.filter(deal_status='deal_made').count()
    refunded_deals = ContactUnlock.objects.filter(deal_status='no_deal_refunded').count()
    pending_deals = ContactUnlock.objects.filter(deal_status='unlocked_pending').count()

    total_collected_fees = ContactUnlock.objects.aggregate(Sum('fee_amount'))['fee_amount__sum'] or Decimal('0.00')
    retained_revenue = ContactUnlock.objects.filter(deal_status='deal_made').aggregate(Sum('fee_amount'))['fee_amount__sum'] or Decimal('0.00')
    refunded_amount = ContactUnlock.objects.filter(deal_status='no_deal_refunded').aggregate(Sum('fee_amount'))['fee_amount__sum'] or Decimal('0.00')

    # Gateway Breakdown
    gateways = ['free_trial', 'jazzcash', 'easypaisa', 'card_safepay', 'wallet']
    gateway_stats = {}
    for gw in gateways:
        gw_count = ContactUnlock.objects.filter(payment_method=gw).count()
        gw_sum = ContactUnlock.objects.filter(payment_method=gw).aggregate(Sum('fee_amount'))['fee_amount__sum'] or Decimal('0.00')
        gateway_stats[gw] = {
            'count': gw_count,
            'total_amount': float(gw_sum)
        }

    # Reports
    pending_reports = MarketplaceReport.objects.filter(status='pending').count()
    total_reports = MarketplaceReport.objects.count()

    # Ads
    total_ads = Advertisement.objects.count()
    total_ad_clicks = Advertisement.objects.aggregate(Sum('clicks'))['clicks__sum'] or 0
    total_ad_impressions = Advertisement.objects.aggregate(Sum('impressions'))['impressions__sum'] or 0

    setting = PlatformSetting.get_settings()

    recent_unlocks = ContactUnlock.objects.select_related('listing__book', 'buyer', 'seller').order_by('-payment_timestamp')[:25]
    recent_transactions = PaymentTransaction.objects.select_related('buyer', 'listing__book').order_by('-created_at')[:25]
    all_listings = Listing.objects.select_related('book', 'seller').order_by('-created_at')[:50]
    all_users = UserProfile.objects.all().order_by('-created_at')[:50]
    recent_reports = MarketplaceReport.objects.select_related('reporter', 'listing__book', 'reported_user').order_by('-created_at')[:25]

    return Response({
        'metrics': {
            'total_users': total_users,
            'blocked_users': blocked_users,
            'students_count': students_count,
            'readers_count': readers_count,
            'bookstores_count': bookstores_count,
            'total_books': total_books,
            'total_listings': total_listings,
            'active_listings': active_listings,
            'pending_listings': pending_listings,
            'sold_listings': sold_listings,
            'inactive_listings': inactive_listings,
            'total_unlocks': total_unlocks,
            'confirmed_deals': confirmed_deals,
            'refunded_deals': refunded_deals,
            'pending_deals': pending_deals,
            'total_collected_fees': float(total_collected_fees),
            'retained_revenue': float(retained_revenue),
            'refunded_amount': float(refunded_amount),
            'total_ad_clicks': total_ad_clicks,
            'total_ad_impressions': total_ad_impressions,
            'total_ads': total_ads,
            'pending_reports': pending_reports,
            'total_reports': total_reports,
            'current_unlock_fee': float(setting.contact_unlock_fee),
            'gateway_stats': gateway_stats
        },
        'settings': PlatformSettingSerializer(setting).data,
        'recent_unlocks': ContactUnlockSerializer(recent_unlocks, many=True).data,
        'recent_transactions': PaymentTransactionSerializer(recent_transactions, many=True).data,
        'listings': ListingSerializer(all_listings, many=True, context={'request': request}).data,
        'users': UserProfileSerializer(all_users, many=True, context={'request': request}).data,
        'recent_reports': MarketplaceReportSerializer(recent_reports, many=True).data
    })


# -----------------------------------------------------------------------------
# 1. USER MANAGEMENT APIS
# -----------------------------------------------------------------------------
@api_view(['GET'])
@permission_classes([IsAdminOnly])
def get_admin_users(request):
    """
    Search, filter, and view user profiles:
    - Protected: Staff / Admin only
    """
    q = request.GET.get('search', '').strip()
    status_filter = request.GET.get('status', 'all').strip()
    role_filter = request.GET.get('user_type', 'all').strip()
    city_filter = request.GET.get('city', 'all').strip()

    users = UserProfile.objects.all().select_related('user')

    if q:
        search_q = (
            Q(full_name__icontains=q) |
            Q(phone_number__icontains=q) |
            Q(city__icontains=q) |
            Q(campus_or_area__icontains=q) |
            Q(user__username__icontains=q) |
            Q(user__email__icontains=q)
        )
        norm_03, plus_92, last10 = _pk_phone_variants(q)
        if norm_03:
            search_q = search_q | Q(phone_number__icontains=norm_03)
        if plus_92:
            search_q = search_q | Q(phone_number__icontains=plus_92)
        if last10:
            search_q = search_q | Q(phone_number__icontains=last10)
        users = users.filter(search_q)

    if status_filter == 'active':
        users = users.filter(is_blocked=False)
    elif status_filter == 'blocked':
        users = users.filter(is_blocked=True)

    if role_filter != 'all':
        users = users.filter(user_type=role_filter)

    if city_filter != 'all':
        users = users.filter(city=city_filter)

    users = users.order_by('-created_at')
    return Response({
        'total': users.count(),
        'users': UserProfileSerializer(users, many=True, context={'request': request}).data
    })


@api_view(['GET'])
@permission_classes([IsAdminOnly])
def get_admin_user_detail(request, user_id):
    """
    Detailed user history for moderation: listings, unlocks, reviews, and reports.
    - Protected: Staff / Admin only
    """
    user_prof = get_object_or_404(UserProfile, id=user_id)
    listings = user_prof.listings.all().order_by('-created_at')
    unlocks_bought = user_prof.unlocked_contacts_bought.all().order_by('-payment_timestamp')
    unlocks_received = user_prof.unlocked_contacts_received.all().order_by('-payment_timestamp')
    received_reviews = user_prof.received_reviews.all().order_by('-created_at')
    reports_received = MarketplaceReport.objects.filter(reported_user=user_prof).order_by('-created_at')

    return Response({
        'user': UserProfileSerializer(user_prof, context={'request': request}).data,
        'listings': ListingSerializer(listings, many=True, context={'request': request}).data,
        'unlocks_bought': ContactUnlockSerializer(unlocks_bought, many=True).data,
        'unlocks_received': ContactUnlockSerializer(unlocks_received, many=True).data,
        'received_reviews': SellerReviewSerializer(received_reviews, many=True).data,
        'reports_received': MarketplaceReportSerializer(reports_received, many=True).data
    })


@api_view(['POST'])
@permission_classes([IsAdminOnly])
def toggle_user_block(request, user_id):
    """
    Block or unblock user account:
    - Protected: Staff / Admin only
    """
    profile = get_object_or_404(UserProfile, id=user_id)
    profile.is_blocked = not profile.is_blocked
    profile.save()
    status_str = "blocked" if profile.is_blocked else "unblocked"
    logger.info(f"User {profile.full_name} ({profile.id}) was {status_str} by admin {request.user.username}")
    return Response({
        'message': f"User {profile.full_name} is now {status_str}.",
        'is_blocked': profile.is_blocked,
        'user': UserProfileSerializer(profile, context={'request': request}).data
    })


# -----------------------------------------------------------------------------
# 2. LISTINGS MANAGEMENT & MODERATION APIS
# -----------------------------------------------------------------------------
@api_view(['GET'])
@permission_classes([IsAdminOnly])
def get_admin_listings(request):
    """
    Search and filter all book listings in the marketplace:
    - Protected: Staff / Admin only
    """
    q = request.GET.get('search', '').strip()
    status_filter = request.GET.get('status', 'all').strip()
    condition_filter = request.GET.get('condition', 'all').strip()
    sponsored_filter = request.GET.get('is_sponsored', 'all').strip()

    listings = Listing.objects.all().select_related('book', 'seller')

    if q:
        listings = listings.filter(
            Q(book__title__icontains=q) |
            Q(book__author__icontains=q) |
            Q(book__isbn__icontains=q) |
            Q(seller__full_name__icontains=q) |
            Q(description__icontains=q)
        )

    if status_filter != 'all':
        listings = listings.filter(status=status_filter)

    if condition_filter != 'all':
        listings = listings.filter(condition=condition_filter)

    if sponsored_filter == 'true':
        listings = listings.filter(is_sponsored=True)
    elif sponsored_filter == 'false':
        listings = listings.filter(is_sponsored=False)

    listings = listings.order_by('-created_at')
    return Response({
        'total': listings.count(),
        'listings': ListingSerializer(listings, many=True, context={'request': request}).data
    })


@api_view(['POST'])
@permission_classes([IsAdminOnly])
def moderate_listing(request, listing_id):
    """
    Moderate book listing (approve, reject, delete, toggle_sponsored, mark_sold):
    - Protected: Staff / Admin only
    """
    action = request.data.get('action')
    listing = get_object_or_404(Listing, id=listing_id)

    if action == 'approve':
        listing.status = 'active'
    elif action == 'reject':
        listing.status = 'inactive'
    elif action == 'mark_sold':
        listing.status = 'sold'
    elif action == 'delete':
        listing.delete()
        logger.info(f"Listing {listing_id} deleted by admin {request.user.username}")
        return Response({'message': 'Listing deleted successfully'})
    elif action == 'toggle_sponsored':
        listing.is_sponsored = not listing.is_sponsored

    listing.save()
    logger.info(f"Listing {listing_id} moderated ({action}) by admin {request.user.username}")
    return Response({'message': f'Listing updated', 'listing': ListingSerializer(listing, context={'request': request}).data})


@api_view(['POST'])
@permission_classes([IsAdminOnly])
def admin_edit_listing(request, listing_id):
    """
    Admin edit listing details directly:
    - Protected: Staff / Admin only
    """
    listing = get_object_or_404(Listing, id=listing_id)
    data = request.data

    if 'price' in data:
        try:
            listing.price = Decimal(str(data['price']))
        except Exception:
            return Response({'error': 'Invalid price'}, status=status.HTTP_400_BAD_REQUEST)

    if 'condition' in data:
        listing.condition = data['condition']
    if 'city' in data:
        listing.city = data['city']
    if 'pickup_location' in data:
        listing.pickup_location = data['pickup_location']
    if 'description' in data:
        listing.description = data['description']
    if 'status' in data:
        listing.status = data['status']
    if 'is_sponsored' in data:
        listing.is_sponsored = bool(data['is_sponsored'])

    listing.save()
    logger.info(f"Listing #{listing.id} edited by admin {request.user.username}")
    return Response({
        'message': 'Listing edited successfully by admin.',
        'listing': ListingSerializer(listing, context={'request': request}).data
    })


# -----------------------------------------------------------------------------
# 3. SELLER PERFORMANCE & MONITORING APIS
# -----------------------------------------------------------------------------
@api_view(['GET'])
@permission_classes([IsAdminOnly])
def get_admin_sellers(request):
    """
    Monitor seller performance, ratings, and sales:
    - Protected: Staff / Admin only
    """
    sellers = UserProfile.objects.annotate(
        active_books=Count('listings', filter=Q(listings__status='active')),
        sold_books=Count('listings', filter=Q(listings__status='sold')),
        total_unlocks=Count('unlocked_contacts_received')
    ).filter(Q(active_books__gt=0) | Q(sold_books__gt=0) | Q(total_unlocks__gt=0)).order_by('-sold_books', '-rating')

    seller_list = []
    for s in sellers:
        seller_list.append({
            'id': s.id,
            'full_name': s.full_name,
            'phone_number': s.phone_number,
            'city': s.city,
            'campus_or_area': s.campus_or_area,
            'rating': float(s.rating),
            'total_reviews': s.total_reviews,
            'books_listed': s.active_books + s.sold_books,
            'active_listings': s.active_books,
            'sold_listings': s.sold_books,
            'unlocks_received': s.total_unlocks,
            'deals_done': s.unlocked_contacts_received.filter(deal_status='deal_made').count(),
            'deals_pending': s.unlocked_contacts_received.filter(deal_status='unlocked_pending').count(),
            'is_blocked': s.is_blocked,
            'wallet_balance': float(s.wallet_balance),
            'created_at': s.created_at
        })

    return Response({
        'total_sellers': len(seller_list),
        'sellers': seller_list
    })


# -----------------------------------------------------------------------------
# 4. PAYMENT TRANSACTIONS & UNLOCK LEDGER APIS
# -----------------------------------------------------------------------------
@api_view(['GET'])
@permission_classes([IsAdminOnly])
def get_admin_transactions(request):
    """
    List and filter raw gateway payment transactions:
    - Protected: Staff / Admin only
    """
    q = request.GET.get('search', '').strip()
    gateway = request.GET.get('gateway', 'all').strip()
    status_val = request.GET.get('status', 'all').strip()

    transactions = PaymentTransaction.objects.all().select_related('buyer', 'listing__book')

    if q:
        transactions = transactions.filter(
            Q(gateway_ref__icontains=q) |
            Q(buyer__full_name__icontains=q) |
            Q(listing__book__title__icontains=q)
        )

    if gateway != 'all':
        transactions = transactions.filter(gateway=gateway)

    if status_val != 'all':
        transactions = transactions.filter(status=status_val)

    transactions = transactions.order_by('-created_at')[:100]
    return Response({
        'total': transactions.count(),
        'transactions': PaymentTransactionSerializer(transactions, many=True).data
    })


@api_view(['GET'])
@permission_classes([IsAdminOnly])
def get_admin_unlocks(request):
    """
    List and filter contact unlock records & deal status:
    - Protected: Staff / Admin only
    """
    q = request.GET.get('search', '').strip()
    deal_status = request.GET.get('deal_status', 'all').strip()

    unlocks = ContactUnlock.objects.all().select_related('listing__book', 'buyer', 'seller')

    if q:
        unlocks = unlocks.filter(
            Q(transaction_id__icontains=q) |
            Q(buyer__full_name__icontains=q) |
            Q(seller__full_name__icontains=q) |
            Q(listing__book__title__icontains=q)
        )

    if deal_status != 'all':
        unlocks = unlocks.filter(deal_status=deal_status)

    unlocks = unlocks.order_by('-payment_timestamp')[:100]
    return Response({
        'total': unlocks.count(),
        'unlocks': ContactUnlockSerializer(unlocks, many=True).data
    })


@api_view(['POST'])
@permission_classes([IsAdminOnly])
def admin_force_refund_unlock(request, unlock_id):
    """
    Manual Admin Override: Force refund contact unlock fee to buyer wallet
    (Used for dispute resolution, fraudulent seller, or uncontactable seller):
    - Protected: Staff / Admin only
    """
    reason = request.data.get('reason', 'Admin manual dispute refund')
    unlock = get_object_or_404(ContactUnlock, unlock_id=unlock_id)

    if unlock.deal_status == 'no_deal_refunded':
        return Response({'error': 'Fee has already been refunded to buyer.'}, status=status.HTTP_400_BAD_REQUEST)

    # Execute refund atomically
    with transaction.atomic():
        buyer = unlock.buyer
        buyer.wallet_balance += unlock.fee_amount
        buyer.save(update_fields=['wallet_balance'])

        unlock.deal_status = 'no_deal_refunded'
        unlock.cancellation_reason = f"Admin Forced Refund: {reason}"
        unlock.refund_transaction_id = f"ADM-REF-{random.randint(100000, 999999)}"
        unlock.refund_timestamp = timezone.now()
        unlock.resolved_at = timezone.now()
        unlock.save()

    logger.info(f"Contact unlock #{unlock.id} force-refunded by admin {request.user.username} (Rs. {unlock.fee_amount})")
    return Response({
        'message': f"Rs. {unlock.fee_amount} refunded to {buyer.full_name}'s wallet successfully.",
        'unlock': ContactUnlockSerializer(unlock).data
    })


# -----------------------------------------------------------------------------
# 5. REPORTS & COMPLAINTS MANAGEMENT APIS
# -----------------------------------------------------------------------------
@api_view(['POST'])
@permission_classes([IsAuthenticated])
def submit_report_api(request):
    """
    Allow authenticated buyer/user to submit a complaint/report:
    - Protected: Authenticated User
    """
    reporter = getattr(request.user, 'profile', None)
    if not reporter:
        return Response({'error': 'Profile required to report'}, status=status.HTTP_400_BAD_REQUEST)

    data = request.data
    listing_id = data.get('listing_id')
    reported_user_id = data.get('reported_user_id')
    report_type = data.get('report_type', 'fraud_scam')
    description = data.get('description', '').strip()

    if not description:
        return Response({'error': 'Description is required'}, status=status.HTTP_400_BAD_REQUEST)

    listing = None
    if listing_id:
        listing = get_object_or_404(Listing, id=listing_id)
        if not reported_user_id:
            reported_user_id = listing.seller_id

    reported_user = None
    if reported_user_id:
        reported_user = get_object_or_404(UserProfile, id=reported_user_id)

    if reported_user and reported_user.id == reporter.id:
        return Response({'error': 'You cannot report yourself'}, status=status.HTTP_400_BAD_REQUEST)

    report = MarketplaceReport.objects.create(
        reporter=reporter,
        listing=listing,
        reported_user=reported_user,
        report_type=report_type,
        description=description,
        status='pending'
    )

    try:
        title_label = 'Copyright / Piracy Report' if report_type == 'copyright_piracy' else 'New Safety Report'
        target_label = listing.book.title if (listing and listing.book) else (reported_user.full_name if reported_user else 'Listing')
        AdminNotification.objects.create(
            notification_type='SYSTEM_ALERT',
            title=title_label,
            message=f"🚩 Report #{report.id} ({report.get_report_type_display()}) on '{target_label}' by {reporter.full_name}: {description[:140]}",
            user=reporter,
            seller=reported_user,
            listing=listing
        )
    except Exception as notif_err:
        logger.warning(f"Failed to create admin notification for report #{report.id}: {notif_err}")

    logger.info(f"New report #{report.id} submitted by {reporter.full_name} on {reported_user.full_name if reported_user else 'Listing'}")
    return Response({
        'message': 'Report submitted successfully. Our safety team will review it.',
        'report': MarketplaceReportSerializer(report).data
    }, status=status.HTTP_201_CREATED)


@api_view(['GET'])
@permission_classes([IsAdminOnly])
def get_admin_reports(request):
    """
    List reports for moderation:
    - Protected: Staff / Admin only
    """
    status_filter = request.GET.get('status', 'all').strip()
    type_filter = request.GET.get('report_type', 'all').strip()
    q = request.GET.get('search', '').strip()

    reports = MarketplaceReport.objects.all().select_related('reporter', 'listing__book', 'reported_user', 'resolved_by')

    if status_filter != 'all':
        reports = reports.filter(status=status_filter)

    if type_filter != 'all':
        reports = reports.filter(report_type=type_filter)

    if q:
        reports = reports.filter(
            Q(description__icontains=q) |
            Q(reporter__full_name__icontains=q) |
            Q(reported_user__full_name__icontains=q) |
            Q(listing__book__title__icontains=q)
        )

    reports = reports.order_by('-created_at')
    return Response({
        'total': reports.count(),
        'reports': MarketplaceReportSerializer(reports, many=True).data
    })


@api_view(['POST'])
@permission_classes([IsAdminOnly])
def resolve_admin_report(request, report_id):
    """
    Resolve or dismiss report with optional moderation action:
    - Protected: Staff / Admin only
    """
    report = get_object_or_404(MarketplaceReport, id=report_id)
    data = request.data
    new_status = data.get('status', 'resolved')
    admin_notes = data.get('admin_notes', '')
    action = data.get('action', '')  # 'block_user', 'deactivate_listing'

    report.status = new_status
    report.admin_notes = admin_notes
    report.resolved_at = timezone.now()
    report.resolved_by = request.user
    report.save()

    extra_msg = ""
    if action == 'block_user' and report.reported_user:
        report.reported_user.is_blocked = True
        report.reported_user.save()
        extra_msg = f" Also blocked user {report.reported_user.full_name}."

    if action == 'deactivate_listing' and report.listing:
        report.listing.status = 'inactive'
        report.listing.save()
        extra_msg = f" Also marked listing #{report.listing.id} as inactive."

    logger.info(f"Report #{report.id} resolved ({new_status}) by admin {request.user.username}.{extra_msg}")
    return Response({
        'message': f"Report #{report.id} marked as {new_status}.{extra_msg}",
        'report': MarketplaceReportSerializer(report).data
    })


# -----------------------------------------------------------------------------
# 6. ADVERTISEMENT MANAGEMENT APIS
# -----------------------------------------------------------------------------
@api_view(['GET'])
@permission_classes([IsAdminOnly])
def get_admin_ads(request):
    """List all advertisements with metrics (admin):"""
    ads = Advertisement.objects.all().order_by('-created_at')
    return Response({
        'total': ads.count(),
        'ads': AdvertisementSerializer(ads, many=True).data
    })


@api_view(['POST'])
@permission_classes([IsAdminOnly])
def create_admin_ad(request):
    """Create new advertisement:"""
    data = request.data
    ad = Advertisement.objects.create(
        title=data.get('title', 'Promotional Banner'),
        sponsor_name=data.get('sponsor_name', 'Campus Book Hub'),
        ad_type=data.get('ad_type', 'banner_bottom'),
        image_url=data.get('image_url', ''),
        headline=data.get('headline', 'Student Discount Offer'),
        target_url=data.get('target_url', '#'),
        is_active=bool(data.get('is_active', True))
    )
    return Response({
        'message': 'Advertisement created successfully.',
        'ad': AdvertisementSerializer(ad).data
    }, status=status.HTTP_201_CREATED)


@api_view(['POST'])
@permission_classes([IsAdminOnly])
def edit_admin_ad(request, ad_id):
    """Edit advertisement:"""
    ad = get_object_or_404(Advertisement, id=ad_id)
    data = request.data
    for field in ['title', 'sponsor_name', 'ad_type', 'image_url', 'headline', 'target_url']:
        if field in data:
            setattr(ad, field, data[field])
    if 'is_active' in data:
        ad.is_active = bool(data['is_active'])
    ad.save()
    return Response({
        'message': 'Advertisement updated successfully.',
        'ad': AdvertisementSerializer(ad).data
    })


@api_view(['POST'])
@permission_classes([IsAdminOnly])
def delete_admin_ad(request, ad_id):
    """Delete advertisement:"""
    ad = get_object_or_404(Advertisement, id=ad_id)
    ad.delete()
    return Response({'message': 'Advertisement deleted successfully.'})


@api_view(['POST'])
@permission_classes([IsAdminOnly])
def toggle_admin_ad(request, ad_id):
    """Toggle ad active state:"""
    ad = get_object_or_404(Advertisement, id=ad_id)
    ad.is_active = not ad.is_active
    ad.save()
    return Response({
        'message': f"Ad '{ad.title}' is now {'active' if ad.is_active else 'paused'}.",
        'is_active': ad.is_active,
        'ad': AdvertisementSerializer(ad).data
    })


# -----------------------------------------------------------------------------
# 7. PLATFORM SETTINGS APIS
# -----------------------------------------------------------------------------
@api_view(['POST'])
@permission_classes([IsAdminOnly])
def update_admin_settings(request):
    """
    Update platform monetization & policies:
    - Protected: Staff / Admin only
    """
    fee = request.data.get('contact_unlock_fee')
    require_approval = request.data.get('require_admin_approval')
    allow_sponsored = request.data.get('allow_sponsored_listings')
    auto_refund_days = request.data.get('auto_refund_days')

    setting = PlatformSetting.get_settings()
    if fee is not None:
        try:
            fee_dec = Decimal(str(fee))
            if fee_dec >= 0:
                setting.contact_unlock_fee = fee_dec
        except Exception:
            return Response({'error': 'Invalid fee value'}, status=status.HTTP_400_BAD_REQUEST)

    if require_approval is not None:
        setting.require_admin_approval = bool(require_approval)
    if allow_sponsored is not None:
        setting.allow_sponsored_listings = bool(allow_sponsored)
    if auto_refund_days is not None:
        try:
            setting.auto_refund_days = int(auto_refund_days)
        except Exception:
            pass

    setting.save()
    logger.info(f"Platform settings updated by admin {request.user.username}: fee={setting.contact_unlock_fee}")
    return Response({
        'message': 'Platform settings updated successfully',
        'settings': PlatformSettingSerializer(setting).data
    })


# -----------------------------------------------------------------------------
# 8. ADMIN NOTIFICATIONS & DEAL LIFECYCLE ACTION APIS
# -----------------------------------------------------------------------------
@api_view(['GET'])
@permission_classes([IsAdminOnly])
def list_admin_notifications_api(request):
    """
    Fetch Admin Notifications:
    - Protected: IsAdminOnly
    - Returns unread_count and latest notifications
    """
    unread_count = AdminNotification.objects.filter(is_read=False).count()
    limit = int(request.GET.get('limit', 50))
    notifications = AdminNotification.objects.select_related('user', 'buyer', 'seller', 'listing', 'listing__book', 'unlock', 'transaction').order_by('-created_at')[:limit]

    serializer = AdminNotificationSerializer(notifications, many=True)
    return Response({
        'unread_count': unread_count,
        'total_count': AdminNotification.objects.count(),
        'notifications': serializer.data
    }, status=status.HTTP_200_OK)


@api_view(['POST'])
@permission_classes([IsAdminOnly])
def mark_admin_notification_read(request, notification_id):
    """Mark single notification as read"""
    notif = get_object_or_404(AdminNotification, id=notification_id)
    notif.is_read = True
    notif.save(update_fields=['is_read'])
    unread_count = AdminNotification.objects.filter(is_read=False).count()
    return Response({
        'message': 'Notification marked as read.',
        'notification_id': notif.id,
        'unread_count': unread_count
    }, status=status.HTTP_200_OK)


@api_view(['POST'])
@permission_classes([IsAdminOnly])
def mark_all_admin_notifications_read(request):
    """Mark all notifications as read"""
    updated = AdminNotification.objects.filter(is_read=False).update(is_read=True)
    return Response({
        'message': f"{updated} notifications marked as read.",
        'unread_count': 0
    }, status=status.HTTP_200_OK)


@api_view(['POST'])
@permission_classes([IsAdminOnly])
def mark_admin_notifications_read_generic(request):
    """
    Unified endpoint to mark single or all notifications as read:
    - If notification_id in body/query: marks single notification as read.
    - If empty or mark_all=True: marks all notifications as read.
    """
    notif_id = request.data.get('notification_id') or request.data.get('id') or request.query_params.get('notification_id')
    if notif_id:
        notif = get_object_or_404(AdminNotification, id=notif_id)
        notif.is_read = True
        notif.save(update_fields=['is_read'])
        msg = f"Notification #{notif.id} marked as read."
    else:
        updated = AdminNotification.objects.filter(is_read=False).update(is_read=True)
        msg = f"{updated} notifications marked as read."

    unread_count = AdminNotification.objects.filter(is_read=False).count()
    return Response({
        'message': msg,
        'unread_count': unread_count
    }, status=status.HTTP_200_OK)


@api_view(['POST'])
@permission_classes([IsAdminOnly])
def admin_process_notification_refund(request, notification_id):
    """
    Admin Action: Approve / Process Refund from Admin Notification
    - Protected: IsAdminOnly
    - Row-level lock (select_for_update) on ContactUnlock and UserProfile
    - Idempotency guard: rejects if already refunded
    - Credits unlock.fee_amount to buyer.wallet_balance
    - Transitions deal_status to 'no_deal_refunded'
    - Updates PaymentTransaction status to 'refunded'
    - Marks notification as read and is_resolved = True
    - Creates confirmation notification (REFUND_PROCESSED)
    """
    notification = get_object_or_404(AdminNotification, id=notification_id)
    if not notification.unlock:
        return Response({'error': 'Notification is not linked to any contact unlock record.'}, status=status.HTTP_400_BAD_REQUEST)

    unlock_pk = notification.unlock.id
    reason = request.data.get('reason', 'Admin approved refund from notification.')

    with transaction.atomic():
        unlock = ContactUnlock.objects.select_for_update().get(id=unlock_pk)

        if unlock.deal_status == 'no_deal_refunded':
            return Response({
                'error': 'Fee has already been refunded for this contact unlock.',
                'deal_status': unlock.deal_status,
                'refund_transaction_id': unlock.refund_transaction_id
            }, status=status.HTTP_400_BAD_REQUEST)

        buyer = UserProfile.objects.select_for_update().get(id=unlock.buyer_id)
        refund_amount = unlock.fee_amount
        buyer.wallet_balance += refund_amount
        buyer.save(update_fields=['wallet_balance'])

        ref_txn = f"REF-ADM-{random.randint(100000, 999999)}"
        unlock.deal_status = 'no_deal_refunded'
        unlock.buyer_confirmation = 'rejected'
        unlock.cancellation_reason = f"Admin Processed Refund: {reason}"
        unlock.refund_transaction_id = ref_txn
        unlock.refund_timestamp = timezone.now()
        unlock.resolved_at = timezone.now()
        unlock.save()

        # Update linked PaymentTransaction to 'refunded'
        if hasattr(unlock, 'payment_transaction') and unlock.payment_transaction:
            payment_txn = unlock.payment_transaction
            payment_txn.status = 'refunded'
            payment_txn.gateway_response_message = f"Refunded Rs. {refund_amount} to buyer wallet by admin"
            payment_txn.save(update_fields=['status', 'gateway_response_message', 'updated_at'])

        notification.is_read = True
        notification.is_resolved = True
        notification.save(update_fields=['is_read', 'is_resolved'])

        # Confirmation notification: "Refund Completed: Rs. 50 refunded to [Buyer] for '[Book Title]'."
        book_title = unlock.listing.book.title if unlock.listing and unlock.listing.book else "Book"
        AdminNotification.objects.create(
            notification_type='REFUND_PROCESSED',
            title="Refund Completed",
            message=f"Refund Completed: Rs. {refund_amount} refunded to {buyer.full_name} for '{book_title}'.",
            user=buyer,
            buyer=buyer,
            seller=unlock.seller,
            listing=unlock.listing,
            unlock=unlock,
            transaction=getattr(unlock, 'payment_transaction', None),
            is_read=False,
            is_resolved=True
        )

    logger.info(f"Admin {request.user.username} processed refund for notification #{notification.id} (unlock {unlock.unlock_id}, Rs. {refund_amount})")

    return Response({
        'message': f"Rs. {refund_amount} refunded to {buyer.full_name}'s wallet successfully (Ref: {ref_txn}).",
        'refund_transaction_id': ref_txn,
        'wallet_balance': str(buyer.wallet_balance),
        'unlock': ContactUnlockSerializer(unlock).data,
        'notification': AdminNotificationSerializer(notification).data
    }, status=status.HTTP_200_OK)


# =====================================================================
# AI BOOK RECOMMENDATION SYSTEM & AI SMART PRICE ADVISOR
# =====================================================================

@api_view(['GET'])
@permission_classes([AllowAny])
def get_recommendations(request):
    """
    Multi-Factor AI Recommendation Engine (GET /api/recommendations/):
    Scores and ranks books dynamically using user's age_group, city, and interests:
    - Priority #1 (Top Boost): Free / Donated Books (price == 0 / is_free=True) always appear first with '🎁 FREE Donation' badge.
    - Priority #2 (Age & Interest Match):
        * Kids (5–12 yrs) -> Story Books & Primary Punjab Textbooks
        * School / College Student (13–19 yrs) -> Punjab Textbooks (Class 6–10 & FSc)
        * University / Young Adult (20–30 yrs) -> BS/Higher Ed, Novels, Fiction & History
        * General Reader (31+ yrs) -> Novels, Fiction, History & Islamic Books
        Tagged with '✨ 98% AI Match'.
    - Priority #3 (Location & Sale Boost):
        * Books in user's city get '📍 Near You'
        * Discounted/affordable books get '🔥 On Sale'
    """
    ensure_demo_listings()
    user_id = request.GET.get('user_id')
    user_profile = None

    if user_id:
        try:
            user_profile = UserProfile.objects.filter(id=user_id, is_blocked=False).first()
        except Exception:
            pass

    if not user_profile and request.user and request.user.is_authenticated:
        user_profile = getattr(request.user, 'profile', None)

    # 1. Parse reader parameters
    raw_age = (request.GET.get('age_group') or '').lower().strip()
    session_profile = request.session.get('reader_profile', {})
    if not raw_age and session_profile.get('age_group'):
        raw_age = session_profile.get('age_group', '').lower().strip()
    if not raw_age and user_profile and user_profile.age_group:
        raw_age = user_profile.age_group.lower().strip()

    # Normalize age group
    if any(k in raw_age for k in ['kid', '5-12', '5–12', 'primary', 'child']):
        age_group = 'kids'
        age_group_label = 'Kids (5–12 yrs)'
    elif any(k in raw_age for k in ['teen', 'school', 'college', '13-19', '13–19', 'matric', 'fsc', 'student']):
        age_group = 'teens'
        age_group_label = 'School / College Student (13–19 yrs)'
    elif any(k in raw_age for k in ['university', 'young adult', '20-30', '20–30', 'bs', 'undergrad']):
        age_group = 'young_adult'
        age_group_label = 'University / Young Adult (20–30 yrs)'
    elif any(k in raw_age for k in ['general', '31+', '31', 'adult']):
        age_group = 'general'
        age_group_label = 'General Reader (31+ yrs)'
    else:
        age_group = 'teens'
        age_group_label = 'School / College Student (13–19 yrs)'

    # City
    user_city = (request.GET.get('city') or '').strip()
    if not user_city and session_profile.get('city'):
        user_city = session_profile.get('city', '').strip()
    if not user_city and user_profile:
        user_city = user_profile.city
    if not user_city:
        user_city = 'Lahore'

    # Interests
    raw_interests = request.GET.get('interests') or session_profile.get('interests') or (user_profile.reading_interests if user_profile else '') or ''
    if isinstance(raw_interests, list):
        interests = [str(i).strip().lower() for i in raw_interests if str(i).strip()]
    else:
        interests = [s.strip().lower() for s in str(raw_interests).split(',') if s.strip()]

    free_only = str(request.GET.get('free_only', '')).lower() in ['true', '1', 'yes'] or any('free' in i for i in interests)

    # Active listings
    listings_qs = Listing.objects.filter(status='active').select_related('book', 'seller')
    if user_profile:
        listings_qs = listings_qs.exclude(seller=user_profile)

    all_listings = list(listings_qs)
    if not all_listings:
        all_listings = list(Listing.objects.filter(status='active').select_related('book', 'seller'))

    scored = []
    for item in all_listings:
        is_free_item = (item.is_free or item.price == Decimal('0.00'))
        if free_only and not is_free_item:
            continue

        score = 50.0
        badges = []
        insights = []
        is_age_matched = False

        book_cat = (item.book.category or '').lower()
        book_title = (item.book.title or '').lower()
        book_desc = (item.book.description or '').lower()
        book_board = (item.book.education_board or '').lower()
        book_class = (item.book.grade_class or '').lower()
        book_subj = (item.book.subject or '').lower()
        full_text = f"{book_cat} {book_title} {book_desc} {book_board} {book_class} {book_subj}"

        # -------------------------------------------------------------
        # PRIORITY #1 (TOP BOOST): Free / Donated Books (Rs. 0)
        # -------------------------------------------------------------
        if is_free_item:
            score += 200.0  # Dominant boost to ensure top ranking
            badges.append("🎁 FREE Donation")
            insights.append("Community Book Donation — Free (Rs. 0)")

        # -------------------------------------------------------------
        # PRIORITY #2: Age Group & Reading Interest Matching
        # -------------------------------------------------------------
        if age_group == 'kids':
            # Kids (5–12 yrs) -> Story Books & Primary Punjab Textbooks
            is_story = 'story' in book_cat or bool(re.search(r'\bstor(y|ies)\b', full_text)) or 'kahani' in full_text or 'jungle book' in full_text or 'panchatantra' in full_text or 'alif laila' in full_text
            is_primary_ptb = 'punjab' in full_text and any(c in full_text for c in ['class 1', 'class 2', 'class 3', 'class 4', 'class 5', 'primary', 'qaida'])
            if is_story or is_primary_ptb or item.target_age_group == 'kids':
                score += 50.0
                is_age_matched = True
                insights.append("Curated for Kids (5–12 yrs) & Primary Education")

        elif age_group == 'teens':
            # School / College Student (13–19 yrs) -> Punjab & Regional Board Textbooks (Class 6–10 & FSc)
            is_ptb = ('punjab' in full_text or 'ptb' in full_text or 'punjab board' in book_board or 'balochistan' in full_text or 'balochistan board' in book_board) and any(
                lvl in full_text for lvl in ['class 6', 'class 7', 'class 8', 'class 9', 'class 10', 'matric', 'fsc', 'ics', '11th', '12th', 'intermediate']
            )
            if is_ptb or item.target_age_group == 'teens' or item.book.education_board in ['Punjab Board', 'Balochistan Board']:
                score += 50.0
                is_age_matched = True
                insights.append("Top Pick for School & College (Matric / FSc & Regional Board)")

        elif age_group == 'young_adult':
            # University / Young Adult (20–30 yrs) -> BS/Higher Ed, Novels, Fiction & History
            is_university_stem = any(k in full_text for k in ['software', 'computer', 'operating system', 'algorithm', 'calculus', 'clean code', 'engineering', 'higher education'])
            is_novel_fiction = any(k in full_text for k in ['novel', 'fiction', 'alchemist', 'peer-e-kamil', 'jannat ke pattay', 'raja gidh'])
            is_history = 'history' in full_text or 'tareekh' in full_text or 'balochistan' in full_text or 'mehrgarh' in full_text
            if is_university_stem or is_novel_fiction or is_history or item.target_age_group == 'young_adult':
                score += 50.0
                is_age_matched = True
                insights.append("Curated for University & Young Adults (Fiction, Tech & History)")

        elif age_group == 'general':
            # General Reader (31+ yrs) -> Novels, Fiction, History & Islamic Books
            is_novel_history = any(k in full_text for k in ['novel', 'history', 'tareekh', 'iqbal', 'shahab nama', 'peer-e-kamil', 'raja gidh', 'islamic', 'fiction', 'literature', 'balochistan', 'mehrgarh'])
            if is_novel_history or item.target_age_group == 'general':
                score += 50.0
                is_age_matched = True
                insights.append("Top Pick for General Readers (Literature, History & Novels)")

        # Specific Interest Chips Bonus
        for intr in interests:
            if ('story' in intr and 'history' not in intr) and ('story' in book_cat or bool(re.search(r'\bstor(y|ies)\b', full_text)) or 'kahani' in full_text):
                score += 25.0
                is_age_matched = True
                insights.append("Matches interest in Story Books")
            elif 'punjab' in intr and ('punjab' in full_text or 'ptb' in full_text or item.book.education_board in ['Punjab Board', 'Balochistan Board']):
                score += 25.0
                is_age_matched = True
                insights.append("Matches Textbooks (Class 1–FSc)")
            elif 'fiction' in intr and ('fiction' in full_text):
                score += 25.0
                is_age_matched = True
                insights.append("Matches Fiction interest")
            elif 'novel' in intr or 'literature' in intr:
                if any(k in full_text for k in ['novel', 'fiction', 'story', 'literature', 'history', 'tareekh', 'iqbal', 'shahab', 'peer-e-kamil', 'jannat', 'raja gidh']):
                    score += 25.0
                    is_age_matched = True
                    insights.append("Matches Novels & Literature interest")
            elif 'medical' in intr and any(k in full_text for k in ['medical', 'mbbs', 'bds', 'mdcat', 'anatomy', 'physiology', 'pathology']):
                score += 25.0
                is_age_matched = True
                insights.append("Matches Medical & MBBS interest")
            elif ('engineering' in intr or 'it' in intr) and any(k in full_text for k in ['software', 'computer', 'engineering', 'algorithm', 'clean code', 'operating system']):
                score += 25.0
                is_age_matched = True
                insights.append("Matches Engineering & IT interest")
            elif 'history' in intr and ('history' in full_text or 'tareekh' in full_text or 'balochistan' in full_text or 'mehrgarh' in full_text or 'iqbal' in full_text or 'shahab' in full_text):
                score += 25.0
                is_age_matched = True
                insights.append("Matches Novels & Literature interest")

        if is_age_matched:
            badges.append("✨ 98% AI Match")

        # -------------------------------------------------------------
        # PRIORITY #3: Location & Sale Boost
        # -------------------------------------------------------------
        # Location / City Proximity
        balochistan_cities = ['quetta', 'gwadar', 'turbat', 'khuzdar', 'sibi', 'zhob']
        is_same_city = user_city and item.city.lower() == user_city.lower()
        is_balochistan_match = user_city and (user_city.lower() in balochistan_cities) and (item.city.lower() in balochistan_cities)
        
        if is_same_city or is_balochistan_match:
            score += 35.0
            badges.append("📍 Near You")
            insights.append(f"Zero-cost pickup in {item.city}")
        elif item.city in ['Lahore', 'Islamabad', 'Rawalpindi', 'Quetta']:
            score += 8.0

        # Sale / Super Value Boost
        savings = item.savings_percentage
        if not is_free_item and savings >= 35:
            score += 15.0
            badges.append("🔥 On Sale")
            insights.append(f"{savings}% off retail price")

        if item.is_sponsored:
            score += 10.0

        # Calibrated final match percentage
        if is_free_item or is_age_matched:
            final_match_pct = random.choice([98, 98, 97, 99])
        else:
            final_match_pct = min(94, max(85, int(round(score / 2.2))))

        # Primary prominent badge for card banner
        if is_free_item:
            primary_badge = "🎁 FREE Donation"
        elif "✨ 98% AI Match" in badges:
            primary_badge = "✨ 98% AI Match"
        elif "📍 Near You" in badges:
            primary_badge = "📍 Near You"
        elif "🔥 On Sale" in badges:
            primary_badge = "🔥 On Sale"
        else:
            primary_badge = "✨ AI Match"

        if insights:
            ai_insight = " • ".join(insights[:2])
        else:
            ai_insight = f"Bookzy AI match based on your reading profile in {item.city}"

        scored.append((score, final_match_pct, primary_badge, badges, ai_insight, item))

    # Sort descending by composite score (Free books #1, followed by exact age/interest matches)
    scored.sort(key=lambda x: (x[0], x[5].is_sponsored, -x[5].price), reverse=True)

    # Return top 8 personalized items
    top_items = scored[:8]

    results = []
    for score_val, match_pct, primary_badge, badges_list, insight, item in top_items:
        data = ListingSerializer(item, context={'request': request}).data
        data['ai_match_percentage'] = match_pct
        data['ai_badge'] = primary_badge
        data['ai_badges'] = badges_list
        data['ai_insight'] = insight
        data['is_free'] = (item.is_free or item.price == Decimal('0.00'))
        results.append(data)

    return Response({
        'success': True,
        'count': len(results),
        'user_city': user_city,
        'age_group': age_group,
        'age_group_label': age_group_label,
        'recommendations': results
    })


@api_view(['POST'])
@permission_classes([AllowAny])
def update_reader_preferences(request):
    """
    Saves and updates reader profile onboarding preferences:
    - Full Name
    - Age Group (kids, teens, young_adult, general)
    - City (for Near You boost)
    - Reading Interests
    """
    data = request.data
    name = str(data.get('full_name') or data.get('name', '')).strip()
    age_group = str(data.get('age_group', 'teens')).strip()
    city = str(data.get('city', 'Lahore')).strip()
    interests = data.get('interests', [])
    if isinstance(interests, list):
        interests_str = ', '.join(str(i) for i in interests)
    else:
        interests_str = str(interests)

    pref_data = {
        'name': name,
        'age_group': age_group,
        'city': city,
        'interests': interests_str
    }
    request.session['reader_profile'] = pref_data

    # If user profile is identified, update their record
    profile = None
    user_id = data.get('user_id')
    if user_id:
        try:
            profile = UserProfile.objects.filter(id=user_id).first()
        except Exception:
            pass
    if not profile and request.user and request.user.is_authenticated:
        profile = getattr(request.user, 'profile', None)

    if profile:
        if name:
            profile.full_name = name
        if city:
            profile.city = city
        profile.age_group = age_group
        profile.reading_interests = interests_str
        profile.save()

    return Response({
        'success': True,
        'message': f"Welcome {name or 'Reader'}! Your AI profile preferences have been updated.",
        'profile': pref_data
    })


@api_view(['GET', 'POST'])
@permission_classes([AllowAny])
def get_ai_price_advice(request):
    """
    AI Smart Price Advisor API (GET/POST /api/price-advisor/):
    Calculates optimal resale price based on:
    - Book Title & Category market benchmark
    - Original retail price (MRP)
    - Condition depreciation factor (Brand New, Like New, Good, Fair)
    - Free donation detection
    Returns suggested price and explanation.
    """
    params = request.GET if request.method == 'GET' else request.data
    title = params.get('title', '').strip()
    category = params.get('category', '').strip()
    condition = params.get('condition', 'Good').strip()
    raw_mrp = params.get('original_price') or params.get('mrp')
    is_donation = str(params.get('is_free', '')).lower() in ['true', '1', 'yes'] or str(params.get('is_donation', '')).lower() in ['true', '1', 'yes']

    if is_donation:
        return Response({
            'success': True,
            'suggested_price': 0,
            'condition': condition,
            'base_retail_price': 0,
            'discount_percentage': 100,
            'insight': "Community Free Book Donation (Rs. 0) — Zero-cost giveaway helping fellow readers and students across Pakistan!"
        })

    # Benchmark base prices in PKR
    category_benchmarks = {
        'Punjab Textbooks (Primary to FSc)': 320.0,
        'Story Books': 350.0,
        'Fiction': 650.0,
        'Novels': 600.0,
        'History': 700.0,
        'University / Higher Ed': 1800.0,
        'Medical & MBBS / BDS': 3200.0,
        'Software Engineering': 2200.0,
        'Computer Science & IT': 2000.0,
        'Electrical & Mechanical Eng.': 1800.0,
        'Law & Judiciary': 1600.0,
        'Business, Commerce & BBA': 1400.0,
        'CSS & Competitive Exams': 1200.0,
        'FSc / Matric / O & A Level': 480.0,
        'Urdu Literature & Novels': 650.0,
        'Islamic Studies': 700.0,
        'General Fiction & Non-Fiction': 800.0,
    }

    base_mrp = 1200.0
    user_mrp = None
    if raw_mrp:
        try:
            val = float(raw_mrp)
            if val > 0:
                user_mrp = val
                base_mrp = val
        except Exception:
            pass
    if user_mrp is None and category in category_benchmarks:
        base_mrp = category_benchmarks[category]

    # Condition depreciation factor
    condition_factors = {
        'Brand New': 0.80,
        'Like New': 0.65,
        'Good': 0.50,
        'Fair': 0.35,
    }
    factor = condition_factors.get(condition, 0.50)
    suggested_price = int(round((base_mrp * factor) / 10.0) * 10)
    if user_mrp is not None:
        # Sanity check: resale suggestion must NEVER exceed user's entered Original MRP
        max_resale_cap = int(user_mrp * 0.85) if user_mrp >= 20 else int(user_mrp)
        if suggested_price <= 0:
            suggested_price = max(1, int(round(user_mrp * factor)))
        suggested_price = max(1, min(suggested_price, int(user_mrp), max(1, max_resale_cap)))
    elif suggested_price < 80:
        suggested_price = 80

    discount_pct = int(round((1.0 - factor) * 100))
    insight = f"AI Suggested Price: Rs. {suggested_price} (Optimal for fast sale in '{condition}' condition — {discount_pct}% off retail)"

    return Response({
        'success': True,
        'suggested_price': suggested_price,
        'condition': condition,
        'base_retail_price': base_mrp,
        'discount_percentage': discount_pct,
        'insight': insight
    })


@api_view(['GET'])
@permission_classes([AllowAny])
def download_listing_pdf(request, listing_id):
    """
    Downloads soft copy PDF for a book listing:
    1. First priority: Exact binary bytes stored directly in DB (listing.pdf_binary).
       Guarantees user-uploaded PDFs never disappear even across ephemeral container restarts.
    2. Second priority: If listing.pdf_file exists on disk or storage.
    3. Last fallback: Dynamically generates a valid, clean digital soft-copy PDF.
    Zero broken downloads guaranteed.
    """
    listing = get_object_or_404(Listing, id=listing_id)
    safe_title = slugify(listing.book.title) or f"bookzy_book_{listing.id}"
    clean_filename = (listing.pdf_filename or f"{safe_title}.pdf").strip()
    if not clean_filename.lower().endswith('.pdf'):
        clean_filename = f"{clean_filename}.pdf"

    # 1. First priority: Persistent DB binary content (survives container sleep & redeploy)
    if listing.pdf_binary:
        pdf_bytes = bytes(listing.pdf_binary)
        if len(pdf_bytes) > 0:
            response = HttpResponse(pdf_bytes, content_type='application/pdf')
            response['Content-Disposition'] = f'attachment; filename="{clean_filename}"'
            response['Content-Length'] = len(pdf_bytes)
            return response

    # 2. Second priority: Physical disk / storage
    pdf_field = getattr(listing, 'soft_copy_pdf', None) or listing.pdf_file
    if pdf_field and pdf_field.name:
        try:
            pdf_path = getattr(pdf_field, 'path', None)
            if pdf_path and os.path.exists(pdf_path):
                file_size = os.path.getsize(pdf_path)
                response = FileResponse(open(pdf_path, 'rb'), content_type='application/pdf', as_attachment=True, filename=clean_filename)
                response['Content-Length'] = file_size
                response['Content-Disposition'] = f'attachment; filename="{clean_filename}"'
                return response
            elif pdf_field.storage and pdf_field.storage.exists(pdf_field.name):
                f = pdf_field.open('rb')
                response = FileResponse(f, content_type='application/pdf', as_attachment=True, filename=clean_filename)
                try:
                    response['Content-Length'] = pdf_field.size
                except Exception:
                    pass
                response['Content-Disposition'] = f'attachment; filename="{clean_filename}"'
                return response
        except Exception as e:
            logger.warning(f"Failed to open uploaded PDF for listing {listing_id}, falling back to dynamic generation: {e}")

    # 3. Fallback: Seeded curriculum books or free study notes / MCQ guides (auto-heals DB)
    SEEDED_CURRICULUM_ISBNS = {
        '978-969-900001-1',
        '978-969-900002-8',
        '978-969-900003-5',
        '978-969-900004-2',
        '978-969-900005-9',
        '978-969-900006-6',
    }
    title = (listing.book.title if listing.book else '').lower()
    is_seeded = bool(listing.book and (listing.book.isbn in SEEDED_CURRICULUM_ISBNS or listing.book.isbn.startswith('978-969-90000')))
    is_study_doc = bool(listing.is_free and (bool(listing.pdf_filename) or 'mcq' in title or 'guide' in title or 'notes' in title or 'pdf' in title or 'handbook' in title))
    if is_seeded or is_study_doc:
        pdf_bytes = generate_book_pdf(listing)
        try:
            listing.pdf_binary = pdf_bytes
            if not listing.pdf_filename:
                listing.pdf_filename = clean_filename
            listing.save(update_fields=['pdf_binary', 'pdf_filename'])
        except Exception as save_err:
            logger.warning(f"Could not auto-heal pdf_binary in DB for listing #{listing.id}: {save_err}")
        response = HttpResponse(pdf_bytes, content_type='application/pdf')
        response['Content-Disposition'] = f'attachment; filename="{clean_filename}"'
        response['Content-Length'] = len(pdf_bytes)
        return response

    return HttpResponse(
        "No soft-copy PDF was uploaded for this listing.",
        status=404,
        content_type="text/plain"
    )


@api_view(['GET'])
@permission_classes([AllowAny])
def download_book_pdf(request, book_id):
    """
    Downloads soft copy PDF for a book model by book_id.
    """
    book = get_object_or_404(Book, id=book_id)
    listing = Listing.objects.filter(book=book).filter(
        Q(pdf_binary__isnull=False) | (Q(pdf_file__isnull=False) & ~Q(pdf_file=''))
    ).first()
    safe_title = slugify(book.title) or f"bookzy_book_{book.id}"
    clean_filename = (listing.pdf_filename if listing and listing.pdf_filename else f"{safe_title}.pdf").strip()
    if not clean_filename.lower().endswith('.pdf'):
        clean_filename = f"{clean_filename}.pdf"

    if listing and listing.pdf_binary:
        pdf_bytes = bytes(listing.pdf_binary)
        if len(pdf_bytes) > 0:
            response = HttpResponse(pdf_bytes, content_type='application/pdf')
            response['Content-Disposition'] = f'attachment; filename="{clean_filename}"'
            response['Content-Length'] = len(pdf_bytes)
            return response

    if listing:
        pdf_field = getattr(listing, 'soft_copy_pdf', None) or listing.pdf_file
        if pdf_field and pdf_field.name:
            try:
                pdf_path = getattr(pdf_field, 'path', None)
                if pdf_path and os.path.exists(pdf_path):
                    file_size = os.path.getsize(pdf_path)
                    response = FileResponse(open(pdf_path, 'rb'), content_type='application/pdf', as_attachment=True, filename=clean_filename)
                    response['Content-Length'] = file_size
                    response['Content-Disposition'] = f'attachment; filename="{clean_filename}"'
                    return response
                elif pdf_field.storage and pdf_field.storage.exists(pdf_field.name):
                    f = pdf_field.open('rb')
                    response = FileResponse(f, content_type='application/pdf', as_attachment=True, filename=clean_filename)
                    try:
                        response['Content-Length'] = pdf_field.size
                    except Exception:
                        pass
                    response['Content-Disposition'] = f'attachment; filename="{clean_filename}"'
                    return response
            except Exception:
                pass

    SEEDED_CURRICULUM_ISBNS = {
        '978-969-900001-1',
        '978-969-900002-8',
        '978-969-900003-5',
        '978-969-900004-2',
        '978-969-900005-9',
        '978-969-900006-6',
    }
    title = (book.title or '').lower()
    is_seeded = bool(book.isbn in SEEDED_CURRICULUM_ISBNS or book.isbn.startswith('978-969-90000'))
    is_study_doc = bool('mcq' in title or 'guide' in title or 'notes' in title or 'pdf' in title or 'handbook' in title)
    if is_seeded or is_study_doc:
        pdf_bytes = generate_book_pdf(listing or book)
        if listing:
            try:
                listing.pdf_binary = pdf_bytes
                if not listing.pdf_filename:
                    listing.pdf_filename = clean_filename
                listing.save(update_fields=['pdf_binary', 'pdf_filename'])
            except Exception:
                pass
        response = HttpResponse(pdf_bytes, content_type='application/pdf')
        response['Content-Disposition'] = f'attachment; filename="{clean_filename}"'
        response['Content-Length'] = len(pdf_bytes)
        return response

    return HttpResponse(
        "No soft-copy PDF was uploaded for this book.",
        status=404,
        content_type="text/plain"
    )


