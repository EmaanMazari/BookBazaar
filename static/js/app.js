/**
 * Bookzy AI Pakistan - Core Marketplace Logic
 * Pakistan's Academic & Used Books Marketplace
 */

const AUTH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function getStoredAuthToken() {
    const raw = STATE.authToken || localStorage.getItem('bookzy_token') || localStorage.getItem('bookloop_token');
    if (!raw || raw === 'null' || raw === 'undefined') return null;
    const trimmed = String(raw).trim();
    return trimmed || null;
}

function normalizePkPhone(raw) {
    if (!raw) return '';
    const stripped = String(raw).trim().replace(/[\s\-\(\)\.]+/g, '');
    if (!stripped || stripped.includes('@') || /[a-zA-Z]/.test(stripped)) return '';
    let digits = stripped.startsWith('+') ? stripped.slice(1) : stripped;
    if (!/^\d+$/.test(digits)) return '';

    if (stripped.startsWith('+92')) {
        digits = digits.slice(2);
    } else if (digits.startsWith('0092')) {
        digits = digits.slice(4);
    } else if (digits.startsWith('092') && digits.length >= 13) {
        digits = digits.slice(3);
    } else if (digits.startsWith('92') && digits.length === 12) {
        digits = digits.slice(2);
    }

    if (digits.length === 10 && digits.startsWith('3')) {
        return '0' + digits;
    }
    if (digits.length === 11 && digits.startsWith('03')) {
        return digits;
    }
    if ((digits.length === 12 || digits.length === 13) && digits.slice(-10).startsWith('3')) {
        return '0' + digits.slice(-10);
    }
    return digits;
}

function normalizePhoneHint(raw) {
    return normalizePkPhone(raw);
}

function savePersistentAuth(userObj, token) {
    if (!userObj && !token) return;
    localStorage.removeItem('bookzy_logged_out');
    sessionStorage.setItem('bookzy_session_active', 'true');
    localStorage.setItem('bookzy_auth_ts', String(Date.now()));
    if (token && token !== 'null' && token !== 'undefined') {
        const cleanTok = String(token).trim();
        localStorage.setItem('bookzy_token', cleanTok);
        localStorage.setItem('bookloop_token', cleanTok);
        STATE.authToken = cleanTok;
    }
    if (userObj && typeof userObj === 'object') {
        localStorage.setItem('bookzy_user', JSON.stringify(userObj));
        if (userObj.id) {
            localStorage.setItem('bb_user_id', String(userObj.id));
        }
        try {
            const phoneKey = normalizePhoneHint(userObj.phone_number || userObj.phone || '');
            if (phoneKey) {
                const hints = JSON.parse(localStorage.getItem('bookzy_recovery_hints') || '{}');
                hints[phoneKey] = {
                    full_name: userObj.full_name || '',
                    city: userObj.city || 'Islamabad'
                };
                localStorage.setItem('bookzy_recovery_hints', JSON.stringify(hints));
            }
        } catch (e) {}
    }
}

function clearPersistentAuth() {
    localStorage.removeItem('bookzy_token');
    localStorage.removeItem('bookloop_token');
    localStorage.removeItem('bb_user_id');
    localStorage.removeItem('bookzy_user');
    localStorage.removeItem('bookzy_auth_ts');
    localStorage.removeItem('bookbazaar_admin_token');
    sessionStorage.removeItem('bookzy_session_active');
    STATE.authToken = null;
}

function getRecoveryHintsForIdentifier(ident) {
    const phoneKey = normalizePhoneHint(ident);
    let hintName = '';
    let hintCity = '';
    try {
        const storedUserRaw = localStorage.getItem('bookzy_user');
        if (storedUserRaw) {
            const u = JSON.parse(storedUserRaw);
            const uPhone = normalizePhoneHint(u.phone_number || u.phone || '');
            if (!phoneKey || !uPhone || uPhone === phoneKey) {
                hintName = u.full_name || '';
                hintCity = u.city || '';
            }
        }
        if ((!hintName || !hintCity) && phoneKey) {
            const hints = JSON.parse(localStorage.getItem('bookzy_recovery_hints') || '{}');
            if (hints[phoneKey]) {
                hintName = hintName || hints[phoneKey].full_name || '';
                hintCity = hintCity || hints[phoneKey].city || '';
            }
        }
    } catch (e) {}
    return { full_name: hintName, city: hintCity };
}

function restoreAuthFromStorage() {
    const isExplicitlyLoggedOut = localStorage.getItem('bookzy_logged_out') === 'true';
    if (isExplicitlyLoggedOut) {
        STATE.currentUser = null;
        STATE.authToken = null;
        return false;
    }

    const authTsRaw = localStorage.getItem('bookzy_auth_ts');
    if (authTsRaw) {
        const authTs = Number(authTsRaw);
        if (!Number.isNaN(authTs) && (Date.now() - authTs) > AUTH_TTL_MS) {
            clearPersistentAuth();
            STATE.currentUser = null;
            return false;
        }
    }

    const savedToken = getStoredAuthToken();
    let storedUser = null;
    try {
        const rawUser = localStorage.getItem('bookzy_user');
        if (rawUser) storedUser = JSON.parse(rawUser);
    } catch (e) {
        storedUser = null;
    }

    if (!savedToken && !storedUser) {
        STATE.currentUser = null;
        STATE.authToken = null;
        return false;
    }

    if (savedToken) {
        STATE.authToken = savedToken;
        if (!localStorage.getItem('bookzy_token')) localStorage.setItem('bookzy_token', savedToken);
        if (!localStorage.getItem('bookloop_token')) localStorage.setItem('bookloop_token', savedToken);
    }
    if (storedUser) {
        STATE.currentUser = storedUser;
    }
    if (!authTsRaw) {
        localStorage.setItem('bookzy_auth_ts', String(Date.now()));
    }
    sessionStorage.setItem('bookzy_session_active', 'true');
    return Boolean(STATE.currentUser || STATE.authToken);
}

const STATE = {
    currentUser: null,
    allUsers: [],
    currentLang: 'en',
    viewMode: 'full', // Default to clean full-screen responsive layout
    activeTab: 'home',
    listings: [],
    allListings: [],
    readerProfile: null,
    aiRecommendations: [],
    favorites: [],
    favoritesOnly: false,
    ads: [],
    platformFee: 50.0,
    authToken: localStorage.getItem('bookzy_token') || localStorage.getItem('bookloop_token') || null,
    activeListingForUnlock: null,
    currentScanResult: null,
    cameraStream: null,
    scanInterval: null,
    barcodeDetector: null,
    torchOn: false
};

function getCookie(name) {
    let cookieValue = null;
    if (document.cookie && document.cookie !== '') {
        const cookies = document.cookie.split(';');
        for (let i = 0; i < cookies.length; i++) {
            const cookie = cookies[i].trim();
            if (cookie.substring(0, name.length + 1) === (name + '=')) {
                cookieValue = decodeURIComponent(cookie.substring(name.length + 1));
                break;
            }
        }
    }
    return cookieValue;
}

function getAuthHeaders(extra = {}) {
    const headers = { ...extra };
    const token = getStoredAuthToken();
    if (token) {
        headers['Authorization'] = `Token ${token}`;
    }
    const csrfToken = getCookie('csrftoken');
    if (csrfToken) {
        headers['X-CSRFToken'] = csrfToken;
    }
    return headers;
}

// Bilingual Translations (English & Urdu)
const I18N = {
    en: {
        brand_name: "Bookzy AI",
        brand_tagline: "Smart Used-Books Marketplace & Recommendation System",
        nav_home: "Home",
        nav_scan: "Scan ISBN",
        nav_sell: "Sell Book",
        nav_deals: "My Unlocks",
        nav_cart: "🛒 Cart",
        nav_profile: "Profile",
        hero_title: "Buy & Sell Used Textbooks Across Pakistan",
        hero_subtitle: "Scan any book barcode to compare seller prices or sell your used books in seconds.",
        scan_now_btn: "Scan Book Barcode",
        sell_now_btn: "Sell a Used Book",
        search_placeholder: "Search by book title, author, or ISBN...",
        all_categories: "All Categories",
        all_cities: "All Cities",
        price_comparison_title: "Price Comparison & Offers",
        lowest_price: "Lowest Price",
        market_retail: "New Book Retail",
        save_percent: "Save up to",
        sellers_available: "Sellers available",
        unlock_contact_fee: "Unlock Contact",
        condition_label: "Condition",
        location_label: "Location",
        sponsored_badge: "Sponsored",
        deal_pending: "Contact Unlocked (Pending Deal)",
        deal_made: "Deal Completed",
        deal_refunded: "No Deal • Rs. 50 Refunded",
        confirm_deal_btn: "Deal Completed",
        cancel_refund_btn: "No Deal / Get Refund",
        seller_phone: "Seller Phone",
        call_seller: "Call Seller",
        whatsapp_seller: "WhatsApp Seller",
        refund_guarantee_badge: "100% Refundable Contact Fee (Rs. 50)",
        refund_guarantee_text: "Fee is kept by Bookzy AI only if deal is finalized; fully refunded if no deal is made.",
        select_payment_method: "Select Local Payment Method",
        jazzcash_wallet: "JazzCash Mobile Account",
        easypaisa_wallet: "Easypaisa Mobile Wallet",
        card_payment: "Debit / Credit Card (Safepay / PayFast)",
        wallet_balance: "Bookzy AI Wallet",
        pay_and_unlock: "Pay & Unlock Seller Contact",
        sell_step1: "Scan or Enter ISBN to Auto-fill Book",
        sell_btn: "Publish Book for Sale",
        view_toggle_mobile: "Phone View",
        view_toggle_full: "Full Screen"
    },
    ur: {
        brand_name: "Bookzy AI (بک زی)",
        brand_tagline: "سمارٹ مستعمل و درسی کتب مارکیٹ پلیس اور AI تجویزاتی نظام",
        nav_home: "ہوم",
        nav_scan: "بارکوڈ اسکین",
        nav_sell: "کتاب بیچیں",
        nav_deals: "میرے رابطے",
        nav_cart: "🛒 کارٹ",
        nav_profile: "پروفائل",
        hero_title: "پاکستان میں درسی اور عام کتب پر بچت کریں",
        hero_subtitle: "کتاب کا بارکوڈ اسکین کریں، سستے ترین ریٹس موازنہ کریں یا پرانی کتاب چند لمحوں میں بیچیں۔",
        scan_now_btn: "کتاب کا بارکوڈ اسکین کریں",
        sell_now_btn: "استعمال شدہ کتاب بیچیں",
        search_placeholder: "کتاب کا نام، مصنف یا آئی ایس بی این تلاش کریں...",
        all_categories: "تمام کیٹیگریز",
        all_cities: "تمام شہر",
        price_comparison_title: "قیمت کا موازنہ اور دستیاب آفرز",
        lowest_price: "سب سے کم قیمت",
        market_retail: "نئی کتاب کی قیمت",
        save_percent: "تخمینی بچت",
        sellers_available: "دستیاب دکاندار و طلبہ",
        unlock_contact_fee: "رابطہ نمبر انلاک کریں",
        condition_label: "حالت",
        location_label: "مقام",
        sponsored_badge: "اسپانسرڈ",
        deal_pending: "رابطہ انلاک ہو گیا (بات چیت جاری)",
        deal_made: "سودا طے پا گیا (کامیاب)",
        deal_refunded: "سودا نہیں ہوا • فیس واپس منتقل ہو گئی",
        confirm_deal_btn: "سودا مکمل ہو گیا",
        cancel_refund_btn: "سودا نہیں ہوا / فیس واپس لیں",
        seller_phone: "بیچنے والے کا فون نمبر",
        call_seller: "براہِ راست کال کریں",
        whatsapp_seller: "واٹس ایپ پر میسج کریں",
        refund_guarantee_badge: "100٪ قابلِ واپسی فیس کی ضمانت (50 روپے)",
        refund_guarantee_text: "اگر بیچنے والے سے سودا نہ بنے تو آپ کی فیس فوری طور پر واپس کر دی جاتی ہے۔",
        select_payment_method: "مقامی ادائیگی کا طریقہ منتخب کریں",
        jazzcash_wallet: "جاز کیش موبائل اکاؤنٹ",
        easypaisa_wallet: "ایزی پیسہ والٹ",
        card_payment: "ڈیبٹ / کریڈٹ کارڈ (سیف پے / پے فاسٹ)",
        wallet_balance: "Bookzy والٹ بیلنس",
        pay_and_unlock: "فیس ادا کریں اور رابطہ حاصل کریں",
        sell_step1: "بارکوڈ اسکین کریں تاکہ معلومات خودبخود درج ہو جائیں",
        sell_btn: "کتاب فروخت کے لیے شائع کریں",
        view_toggle_mobile: "موبائل ویو",
        view_toggle_full: "فل اسکرین"
    }
};

// Live Status Bar Clock updater
function updateLiveClock() {
    const now = new Date();
    const hrs = String(now.getHours()).padStart(2, '0');
    const mins = String(now.getMinutes()).padStart(2, '0');
    const el = document.getElementById('live-time');
    if (el) el.textContent = `${hrs}:${mins}`;
}

// Initialize Application
document.addEventListener('DOMContentLoaded', async () => {
    updateLiveClock();
    setInterval(updateLiveClock, 1000);
    // Ensure empty strips stay hidden by default on startup
    const recentlyStrip = document.getElementById('recently-published-strip');
    if (recentlyStrip) {
        recentlyStrip.classList.add('hidden');
        recentlyStrip.style.setProperty('display', 'none', 'important');
    }
    const searchSec = document.getElementById('search-results-section');
    if (searchSec) {
        searchSec.classList.add('hidden');
        searchSec.style.setProperty('display', 'none', 'important');
    }
    // Immediately restore signed-in UI from localStorage (14-day window) before network fetches
    restoreAuthFromStorage();
    updateUserUI();
    initReaderProfile();
    await loadInitialData();
    setupEventListeners();
    setupAiPriceAdvisor();
    await loadAiRecommendations();
    switchTab('home');
    updateLanguageTexts();

    // Check if logged-in seller has mandatory pending deals requiring confirmation
    if (STATE.currentUser && typeof checkSellerPendingDeals === 'function') {
        await checkSellerPendingDeals();
    }

    // Automatically resume Sell action if user just signed up / signed in
    if (sessionStorage.getItem('bookzy_open_sell_after_reload')) {
        sessionStorage.removeItem('bookzy_open_sell_after_reload');
        const pendingIsbn = sessionStorage.getItem('bookzy_pending_sell_isbn');
        const pendingMode = sessionStorage.getItem('bookzy_pending_sell_mode');
        sessionStorage.removeItem('bookzy_pending_sell_isbn');
        sessionStorage.removeItem('bookzy_pending_sell_mode');
        const isDonateMode = pendingMode === 'donate';
        if (pendingIsbn) {
            setTimeout(() => prefillSellForm(pendingIsbn, isDonateMode), 300);
        } else {
            setTimeout(async () => {
                await openSellSection();
                if (typeof toggleSellFreeDonation === 'function') {
                    toggleSellFreeDonation(isDonateMode);
                }
            }, 300);
        }
    }

    const urlParams = new URLSearchParams(window.location.search);
    const unlockId = urlParams.get('unlock');
    if (unlockId && typeof openUnlockModal === 'function') {
        setTimeout(() => openUnlockModal(parseInt(unlockId, 10)), 250);
    }
});

// Load listings, ads, and authenticated user profile
async function loadInitialData() {
    try {
        const [listingsRes, adsRes] = await Promise.all([
            fetch('/api/listings/'),
            fetch('/api/ads/')
        ]);

        STATE.allListings = await listingsRes.json();
        STATE.listings = STATE.allListings;
        STATE.ads = await adsRes.json();

        // User session initialization (30-day persistent DB session + localStorage sync)
        const hasLocalAuth = restoreAuthFromStorage();
        const savedToken = getStoredAuthToken();
        const isExplicitlyLoggedOut = localStorage.getItem('bookzy_logged_out') === 'true';

        if (hasLocalAuth && STATE.currentUser) {
            updateUserUI();
            updateReaderHeaderUI();
        }

        if ((hasLocalAuth && savedToken) || (window.__BOOKZY_SESSION_AUTH__ && !isExplicitlyLoggedOut)) {
            try {
                const meRes = await fetch('/api/auth/me/', {
                    credentials: 'same-origin',
                    headers: getAuthHeaders()
                });
                if (meRes.ok) {
                    const meData = await meRes.json();
                    STATE.currentUser = meData;
                    savePersistentAuth(meData, meData.token || savedToken);
                } else {
                    // Keep signed-in UI restored from localStorage across transient errors.
                    // Only explicit Sign Out clears localStorage.
                    console.warn("Session sync notice (keeping persistent session):", meRes.status);
                }
            } catch (meErr) {
                console.warn("Session refresh notice (keeping persistent session):", meErr);
            }
        }

        // If reader profile doesn't exist yet, populate from currentUser if available
        if (!getSavedReaderProfile() && STATE.currentUser) {
            STATE.readerProfile = {
                name: STATE.currentUser.full_name || 'Reader',
                age_group: STATE.currentUser.age_group || 'teens',
                city: STATE.currentUser.city || 'Lahore',
                interests: (STATE.currentUser.reading_interests || 'free_only,ptb_textbooks').split(',').map(s => s.trim())
            };
        }

        renderAds();
        renderListings(STATE.listings);
        updateUserUI();
        updateReaderHeaderUI();
    } catch (err) {
        console.error("Initialization error:", err);
    }
}

function updateUserUI() {
    const authBtnLabel = document.getElementById('auth-btn-label');
    const topWallet = document.getElementById('top-user-wallet-display');
    const topBal = document.getElementById('top-user-balance');
    const topWalletPill = document.getElementById('top-wallet-pill');
    const headerMyAccountBtn = document.getElementById('header-my-account-btn');
    const headerMyAccountLabel = document.getElementById('header-my-account-label');
    const mobileMyAccountBtn = document.getElementById('mobile-my-account-btn');
    const mobileMyAccountLabel = document.getElementById('mobile-my-account-label');
    const dropdownMyAccountLabel = document.getElementById('dropdown-my-account-label');
    const topSignOutBtn = document.getElementById('top-signout-btn');
    const dropName = document.getElementById('dropdown-user-name');
    const dropBal = document.getElementById('dropdown-user-balance');
    const profileName = document.getElementById('profile-tab-name');
    const profilePhone = document.getElementById('profile-tab-phone');
    const userMenuContainer = document.getElementById('user-menu-container');

    if (!STATE.currentUser) {
        if (userMenuContainer) userMenuContainer.classList.remove('is-logged-in');
        if (authBtnLabel) authBtnLabel.textContent = 'Sign In / Register';
        if (topWallet) topWallet.textContent = '';
        if (topBal) topBal.textContent = '';
        if (dropName) dropName.textContent = 'Account';
        if (dropBal) dropBal.textContent = 'Rs. 0';
        if (profileName) profileName.textContent = 'Your Account';
        if (profilePhone) profilePhone.textContent = '';
        if (topWalletPill) topWalletPill.classList.add('hidden');
        if (headerMyAccountBtn) headerMyAccountBtn.classList.add('hidden');
        if (mobileMyAccountBtn) mobileMyAccountBtn.classList.add('hidden');
        if (topSignOutBtn) {
            topSignOutBtn.classList.add('hidden');
            topSignOutBtn.classList.remove('flex');
        }
        return;
    }

    const userDisplayName = STATE.currentUser.full_name || 'My Account';
    const realWalletBalance = parseFloat(STATE.currentUser.wallet_balance ?? 0);
    const walletDisplayStr = `Rs. ${Number.isNaN(realWalletBalance) ? '0' : realWalletBalance.toFixed(0)}`;

    if (userMenuContainer) userMenuContainer.classList.add('is-logged-in');
    if (topWalletPill) topWalletPill.classList.remove('hidden');
    if (headerMyAccountBtn) headerMyAccountBtn.classList.remove('hidden');
    if (headerMyAccountLabel) headerMyAccountLabel.textContent = `👤 ${userDisplayName}`;
    if (mobileMyAccountBtn) mobileMyAccountBtn.classList.remove('hidden');
    if (mobileMyAccountLabel) mobileMyAccountLabel.textContent = `👤 ${userDisplayName}`;
    if (dropdownMyAccountLabel) dropdownMyAccountLabel.textContent = `👤 ${userDisplayName}`;
    if (topSignOutBtn) {
        topSignOutBtn.classList.remove('hidden');
        topSignOutBtn.classList.add('flex');
    }

    const nameEl = document.getElementById('current-user-name');
    const balEl = document.getElementById('current-user-balance');

    if (nameEl) nameEl.textContent = STATE.currentUser.full_name;
    if (balEl) balEl.textContent = walletDisplayStr;
    if (topBal) topBal.textContent = walletDisplayStr;
    if (topWallet) topWallet.textContent = walletDisplayStr;

    const profileCity = document.getElementById('profile-tab-city');
    const profileRating = document.getElementById('profile-tab-rating');
    const profileWallet = document.getElementById('profile-tab-wallet');
    const dropPhone = document.getElementById('dropdown-user-phone');

    if (profileName) profileName.textContent = STATE.currentUser.full_name;
    if (profilePhone) profilePhone.textContent = STATE.currentUser.phone_number || '';
    if (profileCity) profileCity.textContent = `${STATE.currentUser.city} (${STATE.currentUser.campus_or_area || 'Campus'})`;
    if (profileRating) profileRating.textContent = `★ ${STATE.currentUser.rating} (${STATE.currentUser.total_reviews} reviews)`;
    if (profileWallet) profileWallet.textContent = `Rs. ${(Number.isNaN(realWalletBalance) ? 0 : realWalletBalance).toFixed(2)}`;
    
    // Display user's actual name in header dropdown button (compact, icon already precedes label)
    if (authBtnLabel) {
        authBtnLabel.textContent = userDisplayName;
    }

    if (dropName) dropName.textContent = STATE.currentUser.full_name;
    if (dropPhone) {
        const subTitle = STATE.currentUser.role ? (STATE.currentUser.role.charAt(0).toUpperCase() + STATE.currentUser.role.slice(1) + ' • Verified') : 'Verified Account';
        dropPhone.innerHTML = `<i class="fa-solid fa-circle-check text-emerald-400 text-[9px] mr-1"></i><span>${subTitle}</span>`;
    }
    if (dropBal) dropBal.textContent = walletDisplayStr;

    updateReaderHeaderUI();
    loadMySellerListings();
}

// User Profile & Navigation Dropdown Controls (Fixes Top-Right Menu Visibility & Interaction)
function toggleUserDropdown() {
    if (!STATE.currentUser) {
        openAuthModal('login');
        return;
    }
    const dropdown = document.getElementById('user-profile-dropdown');
    if (dropdown) dropdown.classList.toggle('hidden');
}

function closeUserDropdown() {
    const dropdown = document.getElementById('user-profile-dropdown');
    if (dropdown) dropdown.classList.add('hidden');
}

// Single Clean Sign Out Handler
function handleUserLogout() {
    const headers = getAuthHeaders();
    fetch('/api/auth/logout/', {
        method: 'POST',
        credentials: 'same-origin',
        headers: headers
    }).catch(() => {});

    STATE.currentUser = null;
    clearPersistentAuth();
    localStorage.setItem('bookzy_logged_out', 'true');

    closeUserDropdown();
    updateUserUI();

    const activeTab = document.querySelector('.tab-page:not(.hidden)')?.id;
    if (activeTab === 'tab-profile' || activeTab === 'tab-deals') {
        switchTab('home');
    }
}

// Close User Dropdown on Click Outside
document.addEventListener('click', (e) => {
    const container = document.getElementById('user-menu-container');
    const dropdown = document.getElementById('user-profile-dropdown');
    if (container && dropdown && !container.contains(e.target)) {
        dropdown.classList.add('hidden');
    }
});

// =========================================================================
// Global Modal Backdrop Click (Outside) & Escape Key Handlers
// =========================================================================
const MODAL_POPUP_DEFS = [
    { id: 'my-account-modal', close: () => (typeof closeMyAccountModal === 'function' ? closeMyAccountModal() : null) },
    { id: 'compliance-modal', close: () => (typeof closeComplianceModal === 'function' ? closeComplianceModal() : null) },
    { id: 'book-webcam-modal', close: () => (typeof closeBookWebcamModal === 'function' ? closeBookWebcamModal() : null) },
    { id: 'reader-onboarding-modal', close: () => (typeof closeReaderOnboardingModal === 'function' ? closeReaderOnboardingModal(true) : null) },
    { id: 'auth-modal', close: () => (typeof closeAuthModal === 'function' ? closeAuthModal() : null) },
    { id: 'unlock-modal', close: () => (typeof closeUnlockModal === 'function' ? closeUnlockModal() : null) },
    { id: 'edit-listing-modal', close: () => (typeof closeEditListingModal === 'function' ? closeEditListingModal() : null) },
    { id: 'review-modal', close: () => (typeof closeReviewModal === 'function' ? closeReviewModal() : null) },
    { id: 'report-issue-modal', close: () => (typeof closeReportModal === 'function' ? closeReportModal() : null) },
    { id: 'interstitial-ad-modal', close: () => (typeof closeInterstitialAd === 'function' ? closeInterstitialAd() : null) },
];

// 1. Close Modal When Clicking Outside the Box (Left, Right, Top, or Bottom Backdrop):
// Clicking anywhere on the dark outer overlay/backdrop outside the white modal card (event.target === modalBackdrop)
// must immediately close that modal (and cleanly stop any active webcam stream if webcam modal is closed).
// Clicking INSIDE the white modal card itself must NOT close the modal.
document.addEventListener('click', (e) => {
    if (!e.target) return;
    for (const def of MODAL_POPUP_DEFS) {
        const modalEl = document.getElementById(def.id);
        if (modalEl && e.target === modalEl) {
            def.close();
            break;
        }
    }
});

// 2. Also Support Escape Key to Close Active Modals:
// Pressing the Escape key on the keyboard should also close whichever modal is currently open.
document.addEventListener('keydown', (e) => {
    // Strictly NO Escape dismissal when Mandatory Deal Confirmation Lock is active
    const lockModal = document.getElementById('mandatory-deal-lock-modal');
    if (lockModal && !lockModal.classList.contains('hidden') && window.getComputedStyle(lockModal).display !== 'none') {
        if (e.key === 'Escape' || e.key === 'Esc') {
            e.preventDefault();
            e.stopPropagation();
            return;
        }
    }

    if (e.key === 'Escape' || e.key === 'Esc') {
        for (const def of MODAL_POPUP_DEFS) {
            const modalEl = document.getElementById(def.id);
            if (modalEl && !modalEl.classList.contains('hidden') && window.getComputedStyle(modalEl).display !== 'none') {
                e.preventDefault();
                def.close();
                return;
            }
        }
        // If scanner tab is open without active overlay modal, Escape cleanly returns to home
        if (typeof STATE !== 'undefined' && STATE.activeTab === 'scan') {
            e.preventDefault();
            if (typeof closeScanModal === 'function') {
                closeScanModal();
            } else if (typeof switchTab === 'function') {
                switchTab('home');
            }
        }
    }
});

// Language Switching (English / Urdu)
function toggleLanguage() {
    STATE.currentLang = STATE.currentLang === 'en' ? 'ur' : 'en';
    const langBtn = document.getElementById('lang-toggle-btn');
    if (langBtn) {
        langBtn.textContent = STATE.currentLang === 'en' ? 'اردو' : 'English';
    }
    document.documentElement.lang = STATE.currentLang;
    document.documentElement.dir = STATE.currentLang === 'ur' ? 'rtl' : 'ltr';
    if (STATE.currentLang === 'ur') {
        document.body.classList.add('urdu-text');
    } else {
        document.body.classList.remove('urdu-text');
    }
    updateLanguageTexts();
}

function updateLanguageTexts() {
    const dict = I18N[STATE.currentLang];
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        if (dict[key]) {
            el.textContent = dict[key];
        }
    });
}

// Navigation & Scroll Helpers
function scrollToBrowse() {
    const el = document.getElementById('browse-section') || document.getElementById('all-offers-section') || document.getElementById('shelf-pills-bar');
    if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}
window.scrollToBrowse = scrollToBrowse;

function toggleMobileNavMenu() {
    const menu = document.getElementById('mobile-nav-dropdown');
    if (menu) {
        menu.classList.toggle('hidden');
    }
}
window.toggleMobileNavMenu = toggleMobileNavMenu;

// View Mode Toggle (Retained for backwards compatibility)
function toggleViewMode() {
    const wrapper = document.getElementById('app-wrapper');
    if (wrapper) {
        wrapper.classList.remove('mobile-device-frame');
    }
}
window.toggleViewMode = toggleViewMode;

// Open unified Sell / Donate + AI Barcode Scanner section directly
async function openBarcodeScanner() {
    if (STATE.currentUser && typeof checkSellerPendingDeals === 'function') {
        const isLocked = await checkSellerPendingDeals();
        if (isLocked) return;
    }

    // Switch directly to unified Sell / Donate + Scanner view (works even before login for ISBN lookup/price compare)
    switchTab('sell', { allowUnauthScan: true, activeNavTab: 'scan' });

    const box = document.getElementById('sell-barcode-scanner-box');
    const idlePrompt = document.getElementById('sell-scanner-idle-prompt');
    const card = document.getElementById('sell-isbn-autofill-card');
    if (box) box.classList.remove('hidden');
    if (idlePrompt) idlePrompt.classList.remove('hidden');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });

    // Start live camera right away (with graceful fallback prompt if permission is denied/unavailable)
    if (typeof startSellBarcodeScanner === 'function') {
        startSellBarcodeScanner();
    }
}
window.openBarcodeScanner = openBarcodeScanner;
window.openScanModal = openBarcodeScanner;
window.closeScanModal = () => switchTab('home');

// Open/activate Sell or Donate section
async function openSellSection() {
    if (!STATE.currentUser) {
        window.openSellAfterAuth = true;
        openAuthModal('register', 'Sign in or create your free Student Seller account (Name, Contact & City) to list books and manage orders.');
        return;
    }
    if (typeof checkSellerPendingDeals === 'function') {
        const isLocked = await checkSellerPendingDeals();
        if (isLocked) return;
    }
    switchTab('sell');
}
window.openSellSection = openSellSection;

// Open/activate My Deals & Unlocks section
function openDealsSection() {
    if (!STATE.currentUser) {
        openAuthModal('login');
        return;
    }
    switchTab('deals');
}
window.openDealsSection = openDealsSection;

// Tab Switching (Centralized & Clean)
function switchTab(tabId, options = {}) {
    const allowUnauthScan = Boolean(options && options.allowUnauthScan);
    if ((tabId === 'sell' || tabId === 'deals' || tabId === 'profile') && !STATE.currentUser && !(tabId === 'sell' && allowUnauthScan)) {
        if (tabId === 'sell') {
            window.openSellAfterAuth = true;
            openAuthModal('register', 'Sign in or create your free Student Seller account (Name, Contact & City) to list books and manage orders.');
        } else {
            openAuthModal('login');
        }
        return;
    }

    // Intercept seller navigation if Mandatory Deal Lock is active
    if ((tabId === 'sell' || tabId === 'profile') && typeof DEAL_LOCK_STATE !== 'undefined' && DEAL_LOCK_STATE.isLocked) {
        if (typeof displayMandatoryDealLockModal === 'function') {
            displayMandatoryDealLockModal();
        }
        return;
    }
    // If navigating away from scanner and camera is active, turn it off
    if (STATE.activeTab === 'scan' && tabId !== 'scan') {
        if (typeof stopCameraScanner === 'function') {
            stopCameraScanner();
        }
    }
    if (STATE.activeTab === 'sell' && tabId !== 'sell') {
        if (typeof stopSellBarcodeScanner === 'function') {
            stopSellBarcodeScanner();
        }
    }

    STATE.activeTab = tabId;

    // Cleanly hide all tab sections and remove any conflicting inline display styles
    document.querySelectorAll('.tab-page').forEach(page => {
        page.classList.add('hidden');
        page.style.removeProperty('display');
    });

    const targetPage = document.getElementById(`tab-${tabId}`);
    if (targetPage) {
        targetPage.classList.remove('hidden');
        targetPage.style.display = 'flex';
    }

    // Scroll smoothly to top of viewport
    window.scrollTo({ top: 0, behavior: 'smooth' });
    const scrollContainer = document.querySelector('.app-content.overflow-y-auto') || document.querySelector('.overflow-y-auto');
    if (scrollContainer) {
        scrollContainer.scrollTop = 0;
    }

    // Update active nav link styling across desktop header and mobile bottom bar
    const navHighlightTab = (options && options.activeNavTab) ? options.activeNavTab : tabId;
    document.querySelectorAll('.nav-tab').forEach(tab => {
        const isHeader = Boolean(tab.closest('header'));
        if (tab.getAttribute('data-tab') === navHighlightTab) {
            tab.classList.add('active');
            if (isHeader) {
                tab.classList.add('text-white', 'bg-white/10');
                tab.classList.remove('text-blue-100');
            } else {
                tab.classList.add('text-blue-700');
                tab.classList.remove('text-slate-400');
            }
        } else {
            tab.classList.remove('active');
            if (isHeader) {
                tab.classList.remove('text-white', 'bg-white/10');
                tab.classList.add('text-blue-100');
            } else {
                tab.classList.remove('text-blue-700');
                tab.classList.add('text-slate-400');
            }
        }
    });

    // Tab-specific initializations
    if (tabId === 'scan') {
        setTimeout(() => {
            const input = document.getElementById('manual-isbn-input');
            if (input) input.focus();
        }, 150);
    } else if (tabId === 'sell') {
        setTimeout(() => {
            const titleInput = document.getElementById('sell-title-input');
            if (titleInput) titleInput.focus();
        }, 150);
    } else if (tabId === 'deals') {
        if (typeof loadUserDeals === 'function') {
            loadUserDeals();
        }
    } else if (tabId === 'profile') {
        if (typeof loadMySellerListings === 'function') {
            loadMySellerListings();
        }
    }
}
window.switchTab = switchTab;

function slugifyBookTitle(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, '')
        .trim()
        .replace(/[\s_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'book';
}

// Dedicated Reusable Book Card Component
function createBookCardHtml(item, options = {}) {
    const isFree = Boolean(item.is_free || parseFloat(item.price) === 0);
    const displayImg = item.display_image || item.photo_url || (item.book && item.book.cover_image) || 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=400';
    const title = item.book ? item.book.title : (item.title || 'Untitled Book');
    const detailUrl = item.detail_url || `/book/${item.id}/${slugifyBookTitle(title)}/`;
    const city = item.city || 'Pakistan';
    const condition = item.condition || 'Good';
    const priceNum = parseFloat(item.price || 0);
    const isSold = item.status === 'sold';
    const isOwner = Boolean(STATE.currentUser && (item.seller_id === STATE.currentUser.id || (item.seller && item.seller.id === STATE.currentUser.id)));
    const isJustScanned = Boolean(options.highlightNew || item.is_just_scanned);

    return `
        <div class="bg-white rounded-2xl border ${isSold ? 'border-slate-200 opacity-95' : (isJustScanned ? 'border-emerald-400 ring-2 ring-emerald-200 shadow-md' : 'border-slate-200 hover:border-blue-300')} shadow-xs hover:shadow-lg transition-all duration-200 overflow-hidden flex flex-col justify-between group h-full relative">
            <div>
                <!-- Book Cover Image -->
                <div class="relative w-full aspect-[3/4] bg-slate-100 overflow-hidden cursor-pointer" onclick="openUnlockModal(${item.id})">
                    <img src="${displayImg}" 
                         alt="${title}" 
                         class="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300 ${isSold ? 'grayscale-25' : ''}"
                         loading="lazy"
                         onerror="this.src='https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=400'">
                    ${isSold ? `
                        <div class="absolute top-2.5 left-2.5 z-10">
                            <span class="bg-slate-950/85 text-white font-black text-[10px] uppercase tracking-wider px-2.5 py-0.5 rounded-full shadow-md border border-white/20 flex items-center gap-1">
                                <i class="fa-solid fa-tag text-[9px]"></i> SOLD
                            </span>
                        </div>
                    ` : (isJustScanned ? `
                        <div class="absolute top-2.5 left-2.5 z-10">
                            <span class="bg-emerald-600 text-white font-black text-[10px] uppercase tracking-wider px-2.5 py-0.5 rounded-full shadow-md border border-white/20 flex items-center gap-1 animate-pulse">
                                <i class="fa-solid fa-sparkles text-[9px]"></i> JUST SCANNED / NEW
                            </span>
                        </div>
                    ` : '')}
                    ${isFree && !isSold ? `
                        <div class="absolute top-2.5 right-2.5">
                            <span class="bg-emerald-600 text-white font-extrabold text-[11px] px-2.5 py-0.5 rounded-full shadow-sm">
                                Free
                            </span>
                        </div>
                    ` : ''}
                </div>

                <!-- Book Details -->
                <div class="p-4 flex flex-col gap-1.5">
                    <!-- City & Condition Tag (e.g., "Lahore • Good") -->
                    <div class="text-xs font-semibold text-slate-500 flex items-center justify-between">
                        <div class="flex items-center gap-1.5 truncate">
                            <i class="fa-solid fa-location-dot text-blue-600 text-[10px]"></i>
                            <span>${city} • ${condition}</span>
                        </div>
                        ${isSold ? `
                            <span class="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.2 rounded bg-slate-200 text-slate-700 shrink-0">
                                SOLD
                            </span>
                        ` : ''}
                    </div>

                    <!-- Book Title (Crawlable SEO Link) -->
                    <h3 class="font-extrabold text-slate-900 text-sm leading-snug line-clamp-2 hover:text-blue-700 transition-colors"
                        title="${title}">
                        <a href="${detailUrl}" class="hover:text-blue-700 hover:underline block">${title}</a>
                    </h3>
                </div>
            </div>

            <!-- Price, Action Buttons & Copyright Report -->
            <div class="px-4 pb-3 pt-3 mt-auto border-t border-slate-100 space-y-2">
                <div class="flex items-center justify-between gap-2">
                    <div>
                        ${isFree ? `
                            <span class="inline-block text-xs font-black uppercase text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
                                Free
                            </span>
                        ` : `
                            <div class="flex items-baseline gap-1">
                                <span class="text-base font-black text-blue-900">Rs. ${priceNum.toFixed(0)}</span>
                            </div>
                        `}
                    </div>

                    <div class="flex items-center gap-1.5 shrink-0">
                        ${isOwner && !isSold ? `
                            <button onclick="event.stopPropagation(); markListingAsSoldAction(${item.id})" 
                                    class="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs transition-all shadow-xs hover:shadow flex items-center gap-1 active:scale-95 cursor-pointer" 
                                    title="Mark this book as Sold">
                                <i class="fa-solid fa-check text-[10px]"></i>
                                <span>✓ Mark as Sold</span>
                            </button>
                        ` : ''}

                        ${isSold ? `
                            <span class="px-3 py-1 bg-slate-100 text-slate-600 font-bold rounded-xl text-xs border border-slate-200">
                                SOLD
                            </span>
                        ` : (Boolean(item.has_pdf) ? `
                            <a href="${item.pdf_url || `/api/listings/${item.id}/download-pdf/`}" download 
                               onclick="event.stopPropagation()"
                               title="Download Soft Copy (PDF)"
                               class="px-2.5 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 hover:text-blue-900 border border-blue-200 hover:border-blue-300 font-extrabold rounded-xl text-xs transition-all shadow-xs flex items-center gap-1 active:scale-95">
                                <i class="fa-solid fa-file-arrow-down text-blue-600 text-xs"></i>
                                <span class="text-[11px]">Download PDF</span>
                            </a>
                            <button onclick="openUnlockModal(${item.id})" 
                                    class="px-3 py-1.5 ${isFree ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-blue-600 hover:bg-blue-700'} text-white font-bold rounded-xl text-xs transition-colors shadow-xs hover:shadow flex items-center gap-1 active:scale-95 cursor-pointer">
                                <span>${isFree ? 'Claim' : 'View Details'}</span>
                            </button>
                        ` : (isFree ? `
                            <button onclick="openUnlockModal(${item.id})" 
                                    class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs transition-colors shadow-xs hover:shadow flex items-center gap-1 active:scale-95 cursor-pointer">
                                <span>Free Physical Copy (Claim)</span>
                            </button>
                        ` : `
                            <button onclick="openUnlockModal(${item.id})" 
                                    class="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl text-xs transition-colors shadow-xs hover:shadow flex items-center gap-1.5 active:scale-95 cursor-pointer">
                                <span>View Details</span>
                            </button>
                        `))}
                    </div>
                </div>
                ${Boolean(item.has_pdf) ? `
                    <div class="pt-1">
                        <span class="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full leading-tight">
                            📝 Student Notes / Original PDF (Copyright-Safe)
                        </span>
                    </div>
                ` : ''}
                <div class="flex items-center justify-between pt-1 border-t border-slate-50">
                    <a href="${detailUrl}" class="text-[10px] font-bold text-blue-700 hover:underline">Book Page →</a>
                    <button type="button" onclick="event.stopPropagation(); openReportModal(${item.id}, 'copyright_piracy')"
                            class="text-[10px] font-semibold text-slate-400 hover:text-rose-600 flex items-center gap-1 transition-colors cursor-pointer"
                            title="Report Copyright to /admin-panel/ reports">
                        <i class="fa-solid fa-flag text-[9px]"></i>
                        <span>Report Copyright</span>
                    </button>
                </div>
            </div>
        </div>
    `;
}

// Shared category predicates for homepage shelves & top pill filtering
function isKidsBookItem(item) {
    const cat = item.book?.category || item.category || '';
    const age = item.target_age_group || item.book?.target_age_group || '';
    const title = (item.book?.title || item.title || '').toLowerCase();
    const subj = (item.book?.subject || item.subject || '').toLowerCase();

    if (cat === 'History' || title.includes('history') || title.includes('tareekh') || subj.includes('history') || title.includes('balochistan')) {
        return false;
    }
    if (cat !== 'Kids & Children' && (cat.includes('Textbook') || cat.includes('Matric') || cat.includes('FSc') || cat.includes('Engineering') || cat.includes('Medical') || title.includes('textbook') || title.includes('punjab board'))) {
        return false;
    }
    if (age === 'general' || age === 'adult') {
        return false;
    }

    return cat === 'Kids & Children' ||
           cat === 'Story Books' ||
           title.includes('sheikh chilli') ||
           title.includes('taleem-o-tarbiyat') ||
           title.includes('chalawa') ||
           title.includes('alif laila') ||
           title.includes('aesop') ||
           title.includes('jungle book') ||
           title.includes('cinderella') ||
           title.includes('fairy tales') ||
           title.includes('fables') ||
           (title.includes('kahani') && !title.includes('history')) ||
           (title.includes('story') && !title.includes('history')) ||
           title.includes('bachon');
}

function isHistoryBookItem(item) {
    const cat = item.book?.category || item.category || '';
    const title = (item.book?.title || item.title || '').toLowerCase();
    const subj = (item.book?.subject || item.subject || '').toLowerCase();
    const desc = (item.description || item.book?.description || '').toLowerCase();

    if (title.includes('physics') || title.includes('chemistry') || title.includes('mathematics') || title.includes('biology') || title.includes('computer')) {
        return false;
    }
    if (['Story Books', 'Kids & Children', 'Fiction', 'Novels', 'Fiction & Novels', 'Medical & MBBS / BDS', 'Medical & MBBS'].includes(cat)) {
        return false;
    }

    return cat === 'History' ||
           subj.includes('history') ||
           title.includes('history') ||
           title.includes('tareekh') ||
           title.includes('iqbal') ||
           title.includes('balochistan') ||
           title.includes('mehrgarh') ||
           desc.includes('history');
}

function isFictionNovelItem(item) {
    const cat = item.book?.category || item.category || '';
    const title = (item.book?.title || item.title || '').toLowerCase();
    const subj = (item.book?.subject || item.subject || '').toLowerCase();

    if (['History', 'Story Books', 'Kids & Children', 'Medical & MBBS / BDS', 'Medical & MBBS', 'Punjab Textbooks (Primary to FSc)'].includes(cat)) {
        return false;
    }

    return [
        'Fiction & Novels', 'Novels & Literature', 'Fiction', 'Novels',
        'Urdu Literature & Novels', 'Literature & Fiction', 'General Fiction & Non-Fiction'
    ].includes(cat) || title.includes('novel') || title.includes('fiction') || subj.includes('literature');
}

function isEngineeringBookItem(item) {
    const cat = item.book?.category || item.category || '';
    const title = (item.book?.title || item.title || '').toLowerCase();
    const subj = (item.book?.subject || item.subject || '').toLowerCase();
    return ['Engineering & IT', 'Software Engineering', 'Computer Science & IT', 'Electrical & Mechanical Eng.'].includes(cat) ||
           title.includes('software') || title.includes('algorithm') || title.includes('operating system') ||
           title.includes('clean code') || title.includes('computer') || subj.includes('engineering') || subj.includes('computer');
}

function isMedicalBookItem(item) {
    const cat = item.book?.category || item.category || '';
    const title = (item.book?.title || item.title || '').toLowerCase();
    const subj = (item.book?.subject || item.subject || '').toLowerCase();
    const desc = (item.description || item.book?.description || '').toLowerCase();
    return cat === 'Medical & MBBS' || cat === 'Medical & MBBS / BDS' || cat.includes('Medical') || cat.includes('MBBS') || cat.includes('BDS') ||
           title.includes('physiology') || title.includes('anatomy') || title.includes('pathology') ||
           title.includes('biochemistry') || title.includes('mdcat') || title.includes('mbbs') ||
           title.includes('guyton') || title.includes('snell') || title.includes('robbins') ||
           title.includes('chaurasia') || title.includes('harper') ||
           subj.includes('medical') || subj.includes('physiology') || subj.includes('anatomy') ||
           desc.includes('mbbs') || desc.includes('medical college') || desc.includes('mdcat');
}

// Render dedicated shelves on the homepage
function renderShelves(listings) {
    const list = Array.isArray(listings) ? listings : [];

    // 1. Free Donated Books (Community Giveaway - Rs. 0) — only visible when free books exist
    const freeContainer = document.getElementById('free-books-container');
    const freeSection = document.getElementById('free-books-section');
    if (freeContainer) {
        const freeItems = list.filter(item => Boolean(item.is_free || parseFloat(item.price) === 0));
        if (freeItems.length > 0) {
            if (freeSection) {
                freeSection.classList.remove('hidden');
                freeSection.style.removeProperty('display');
            }
            freeContainer.innerHTML = freeItems.slice(0, 12).map(item => createBookCardHtml(item)).join('');
        } else {
            if (freeSection) {
                freeSection.classList.add('hidden');
                freeSection.style.display = 'none';
            }
            freeContainer.innerHTML = '';
        }
    }

    if (!list.length) return;

    // 2. Punjab Textbooks (Class 1 to FSc)
    renderPtbShelf(list, CURRENT_PTB_FILTER);

    // 3. Kids & Children
    const kidsContainer = document.getElementById('kids-books-container');
    const kidsSection = document.getElementById('kids-books-section');
    if (kidsContainer) {
        const priorityKidsTitles = [
            'sheikh chilli',
            'taleem-o-tarbiyat',
            'chalawa',
            'alif laila',
            'aesop',
            'jungle book',
            'cinderella'
        ];
        const rawKidsItems = list.filter(isKidsBookItem);
        const seenIsbns = new Set();
        const kidsItems = [];

        for (const pk of priorityKidsTitles) {
            for (const item of rawKidsItems) {
                const key = item.book?.isbn || `id-${item.id}`;
                const title = (item.book?.title || '').toLowerCase();
                if (title.includes(pk) && !seenIsbns.has(key)) {
                    kidsItems.push(item);
                    seenIsbns.add(key);
                    break;
                }
            }
        }
        for (const item of rawKidsItems) {
            const key = item.book?.isbn || `id-${item.id}`;
            if (!seenIsbns.has(key)) {
                kidsItems.push(item);
                seenIsbns.add(key);
            }
        }

        if (kidsSection) {
            kidsSection.classList.remove('hidden');
            kidsSection.style.removeProperty('display');
        }
        if (kidsItems.length > 0) {
            kidsContainer.innerHTML = kidsItems.slice(0, 8).map(item => createBookCardHtml(item)).join('');
        } else {
            kidsContainer.innerHTML = `<div class="col-span-full p-6 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-xs text-slate-500">No Kids &amp; Children books listed yet.</div>`;
        }
    }

    // 4. History
    const historyContainer = document.getElementById('history-books-container') || document.getElementById('history-literature-container');
    const historySection = document.getElementById('history-books-section');
    if (historyContainer) {
        const histItems = list.filter(isHistoryBookItem).sort((a, b) => {
            const titleA = (a.book?.title || '').toLowerCase();
            const titleB = (b.book?.title || '').toLowerCase();
            if (titleA.includes('balochistan') && !titleB.includes('balochistan')) return -1;
            if (!titleA.includes('balochistan') && titleB.includes('balochistan')) return 1;
            return 0;
        });
        if (historySection) {
            historySection.classList.remove('hidden');
            historySection.style.removeProperty('display');
        }
        if (histItems.length > 0) {
            historyContainer.innerHTML = histItems.slice(0, 8).map(item => createBookCardHtml(item)).join('');
        } else {
            historyContainer.innerHTML = `<div class="col-span-full p-6 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-xs text-slate-500">No History books listed yet.</div>`;
        }
    }

    // 5. Fiction & Novels
    const fictionContainer = document.getElementById('fiction-novels-container') || document.getElementById('novels-literature-container');
    const fictionSection = document.getElementById('fiction-novels-section') || document.getElementById('novels-literature-section');
    if (fictionContainer) {
        const fictionItems = list.filter(isFictionNovelItem);
        if (fictionSection) {
            fictionSection.classList.remove('hidden');
            fictionSection.style.removeProperty('display');
        }
        if (fictionItems.length > 0) {
            fictionContainer.innerHTML = fictionItems.slice(0, 8).map(item => createBookCardHtml(item)).join('');
        } else {
            fictionContainer.innerHTML = `<div class="col-span-full p-6 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-xs text-slate-500">No Fiction &amp; Novels listed yet.</div>`;
        }
    }

    // 6. Engineering & IT Textbooks
    const engContainer = document.getElementById('engineering-books-container');
    const engSection = document.getElementById('engineering-books-section');
    if (engContainer) {
        const engItems = list.filter(isEngineeringBookItem);
        if (engItems.length > 0) {
            engContainer.innerHTML = engItems.slice(0, 8).map(item => createBookCardHtml(item)).join('');
            if (engSection) engSection.classList.remove('hidden');
        } else {
            if (engSection) engSection.classList.add('hidden');
        }
    }

    // 7. Medical & MBBS Textbooks
    const medicalContainer = document.getElementById('medical-books-grid') || document.getElementById('medical-books-container');
    const medicalSection = document.getElementById('medical-books-section');
    if (medicalContainer) {
        const medItems = list.filter(isMedicalBookItem);
        if (medicalSection) {
            medicalSection.classList.remove('hidden');
            medicalSection.style.removeProperty('display');
        }
        if (medItems.length > 0) {
            medicalContainer.innerHTML = medItems.slice(0, 8).map(item => createBookCardHtml(item)).join('');
        } else {
            medicalContainer.innerHTML = `<div class="col-span-full p-6 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-xs text-slate-500">No Medical &amp; MBBS books listed yet.</div>`;
        }
    }
}

let CURRENT_PTB_FILTER = 'all';

function filterPtbByClass(classKey, btn) {
    CURRENT_PTB_FILTER = classKey;
    if (btn) {
        document.querySelectorAll('#ptb-filter-pills .ptb-class-pill').forEach(p => {
            p.classList.remove('active', 'bg-blue-600', 'text-white', 'shadow-xs');
            p.classList.add('bg-slate-100', 'text-slate-700');
        });
        btn.classList.add('active', 'bg-blue-600', 'text-white', 'shadow-xs');
        btn.classList.remove('bg-slate-100', 'text-slate-700');
    }
    renderPtbShelf(STATE.allListings && STATE.allListings.length ? STATE.allListings : STATE.listings, classKey);
}

function renderPtbShelf(listings, filterClass = 'all') {
    const container = document.getElementById('ptb-textbooks-container');
    const section = document.getElementById('ptb-textbooks-section');
    if (!container || !listings) return;

    // Filter to PTB / Regional Board items
    const ptbItems = listings.filter(item => {
        const cat = item.book?.category || '';
        if (cat === 'History' || cat === 'Story Books' || cat === 'Fiction' || cat === 'Novels' || cat === 'Urdu Literature & Novels' || cat === 'Medical & MBBS / BDS') {
            return false;
        }
        const board = (item.book?.education_board || '').toLowerCase();
        const title = (item.book?.title || '').toLowerCase();
        return cat === 'Punjab Textbooks (Primary to FSc)' || board.includes('punjab') || title.includes('punjab') || title.includes('ptb') || ((board.includes('balochistan') || title.includes('balochistan')) && (cat.includes('Textbook') || cat.includes('Matric') || cat.includes('FSc') || title.includes('class') || title.includes('grade')));
    });

    if (ptbItems.length === 0) {
        if (section) section.classList.add('hidden');
        return;
    }
    if (section) section.classList.remove('hidden');

    // Apply class filter
    let filtered = ptbItems;
    if (filterClass === 'primary') {
        filtered = ptbItems.filter(item => {
            const cls = (item.book?.grade_class || '').toLowerCase();
            const title = (item.book?.title || '').toLowerCase();
            return cls.includes('primary') || cls.includes('class 1') || cls.includes('class 2') || cls.includes('class 3') || cls.includes('class 4') || cls.includes('class 5') || title.includes('class 1') || title.includes('class 2') || title.includes('class 3') || title.includes('class 4') || title.includes('class 5') || title.includes('primary');
        });
    } else if (filterClass === 'middle') {
        filtered = ptbItems.filter(item => {
            const cls = (item.book?.grade_class || '').toLowerCase();
            const title = (item.book?.title || '').toLowerCase();
            return cls.includes('middle') || cls.includes('class 6') || cls.includes('class 7') || cls.includes('class 8') || title.includes('class 6') || title.includes('class 7') || title.includes('class 8') || title.includes('middle');
        });
    } else if (filterClass === 'matric') {
        filtered = ptbItems.filter(item => {
            const cls = (item.book?.grade_class || '').toLowerCase();
            const title = (item.book?.title || '').toLowerCase();
            return cls.includes('matric') || cls.includes('class 9') || cls.includes('class 10') || cls.includes('ssc') || title.includes('matric') || title.includes('9th') || title.includes('10th') || title.includes('class 9') || title.includes('class 10');
        });
    } else if (filterClass === 'fsc') {
        filtered = ptbItems.filter(item => {
            const cls = (item.book?.grade_class || '').toLowerCase();
            const title = (item.book?.title || '').toLowerCase();
            return cls.includes('fsc') || cls.includes('class 11') || cls.includes('class 12') || cls.includes('hssc') || cls.includes('intermediate') || title.includes('fsc') || title.includes('11th') || title.includes('12th') || title.includes('part 1') || title.includes('part 2');
        });
    }

    if (filtered.length === 0) {
        container.innerHTML = `
            <div class="col-span-full p-8 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200">
                <p class="text-xs text-slate-500 font-medium">No Punjab Textbooks listed in this specific class tier yet.</p>
                <button type="button" onclick="switchTab('sell'); toggleSellFreeDonation(true);" class="mt-2 text-xs font-bold text-blue-700 hover:underline">Donate or Sell One Now</button>
            </div>
        `;
        return;
    }

    container.innerHTML = filtered.slice(0, 8).map(item => createBookCardHtml(item)).join('');
}

const BOARD_PILL_SHORT_LABELS = {
    punjab_board: '🎓 Punjab Board',
    federal_board: '🎓 Federal Board',
    sindh_board: '🎓 Sindh Board',
    kpk_board: '🎓 KPK Board',
    cambridge: '🎓 Cambridge'
};

function handleBoardPillChange(boardKey) {
    if (!boardKey || boardKey === 'all') {
        filterShelfSection('all');
        return;
    }
    filterShelfSection(boardKey);
}
window.handleBoardPillChange = handleBoardPillChange;

function setActiveShelfPill(shelfKey) {
    const pills = document.querySelectorAll('#shelf-pills-bar .shelf-pill-btn');
    pills.forEach(p => {
        p.classList.remove('active', 'bg-blue-600', 'text-white', 'shadow-xs');
        p.classList.add('bg-white');
        if (p.id === 'shelf-pill-free_pdfs') {
            p.classList.add('text-emerald-800', 'border-emerald-300');
            p.classList.remove('text-slate-700', 'border-slate-200');
        } else {
            p.classList.add('text-slate-700', 'border-slate-200');
        }
    });

    const boardPill = document.getElementById('board-selector-pill');
    const boardLabel = document.getElementById('board-selector-label');
    const boardSelect = document.getElementById('board-selector-select');

    if (BOARD_PILL_SHORT_LABELS[shelfKey]) {
        if (boardPill) {
            boardPill.classList.add('active', 'bg-blue-600', 'text-white', 'shadow-xs');
            boardPill.classList.remove('bg-white', 'text-slate-700', 'border-slate-200');
        }
        if (boardLabel) boardLabel.textContent = BOARD_PILL_SHORT_LABELS[shelfKey];
        if (boardSelect) boardSelect.value = shelfKey;
        return;
    }

    if (boardLabel) boardLabel.textContent = '🎓 Education Boards';
    if (boardSelect) boardSelect.value = 'all';

    const activePill = document.getElementById(`shelf-pill-${shelfKey}`);
    if (activePill) {
        activePill.classList.add('active', 'bg-blue-600', 'text-white', 'shadow-xs');
        activePill.classList.remove('bg-white', 'text-slate-700', 'text-emerald-800', 'border-slate-200', 'border-emerald-300');
    }
}

function filterShelfSection(shelfKey) {
    const searchSection = document.getElementById('search-results-section');
    const searchGrid = document.getElementById('search-results-grid');
    const searchTitle = document.getElementById('search-results-title');
    const searchSubtitle = document.getElementById('search-results-subtitle');
    const searchInput = document.getElementById('search-input');
    if (searchInput && searchInput.value) {
        searchInput.value = '';
        const clearBtn = document.getElementById('search-clear-input-btn');
        if (clearBtn) clearBtn.classList.add('hidden');
    }

    setActiveShelfPill(shelfKey);

    const allShelfSections = document.querySelectorAll('.shelf-section');

    if (shelfKey === 'all') {
        if (searchSection) {
            searchSection.classList.add('hidden');
            searchSection.style.setProperty('display', 'none', 'important');
            if (searchGrid) searchGrid.innerHTML = '';
        }
        const hasFreeBooks = (STATE.allListings && STATE.allListings.length ? STATE.allListings : STATE.listings || []).some(
            item => Boolean(item.is_free || parseFloat(item.price) === 0)
        );
        allShelfSections.forEach(sec => {
            if (sec.id === 'free-books-section' && !hasFreeBooks) {
                sec.classList.add('hidden');
                sec.style.display = 'none';
            } else {
                sec.classList.remove('hidden');
                sec.style.removeProperty('display');
            }
        });
        return;
    }

    const source = (STATE.allListings && STATE.allListings.length) ? STATE.allListings : (STATE.listings || []);
    const categoryMeta = {
        punjab_board: {
            label: 'Punjab Board',
            fn: (item) => {
                const cat = item.book?.category || '';
                const board = (item.book?.education_board || '').toLowerCase();
                const title = (item.book?.title || '').toLowerCase();
                return cat === 'Punjab Board' || cat === 'Punjab Textbooks (Primary to FSc)' || board.includes('punjab') || title.includes('punjab') || title.includes('ptb');
            }
        },
        federal_board: {
            label: 'Federal Board',
            fn: (item) => {
                const cat = item.book?.category || '';
                const board = (item.book?.education_board || '').toLowerCase();
                const title = (item.book?.title || '').toLowerCase();
                return cat === 'Federal Board' || board.includes('federal') || title.includes('federal') || title.includes('fbise');
            }
        },
        sindh_board: {
            label: 'Sindh Board (STBB)',
            fn: (item) => {
                const cat = item.book?.category || '';
                const board = (item.book?.education_board || '').toLowerCase();
                const title = (item.book?.title || '').toLowerCase();
                const city = (item.city || '').toLowerCase();
                return board.includes('sindh') || title.includes('sindh') || title.includes('stbb') || (cat === 'Sindh & KPK' && ['karachi', 'hyderabad', 'sukkur'].includes(city));
            }
        },
        kpk_board: {
            label: 'KPK Board (KPKB)',
            fn: (item) => {
                const cat = item.book?.category || '';
                const board = (item.book?.education_board || '').toLowerCase();
                const title = (item.book?.title || '').toLowerCase();
                const city = (item.city || '').toLowerCase();
                return board.includes('kpk') || title.includes('kpk') || title.includes('khyber') || (cat === 'Sindh & KPK' && ['peshawar', 'abbottabad'].includes(city));
            }
        },
        cambridge: {
            label: 'Cambridge (O / A Levels)',
            fn: (item) => {
                const cat = item.book?.category || '';
                const board = (item.book?.education_board || '').toLowerCase();
                const title = (item.book?.title || '').toLowerCase();
                return board.includes('cambridge') || board.includes('edexcel') || title.includes('cambridge') || title.includes('o level') || title.includes('a level') || title.includes('igcse') || (cat.includes('O & A Level') && !board.includes('punjab') && !board.includes('federal'));
            }
        },
        sindh_kpk: {
            label: 'Sindh & KPK',
            fn: (item) => {
                const cat = item.book?.category || '';
                const board = (item.book?.education_board || '').toLowerCase();
                const city = (item.city || '').toLowerCase();
                return cat === 'Sindh & KPK' || board.includes('sindh') || board.includes('kpk') || ['karachi', 'hyderabad', 'sukkur', 'peshawar', 'abbottabad'].includes(city);
            }
        },
        medical: {
            label: 'Medical & MBBS',
            fn: isMedicalBookItem
        },
        engineering_it: {
            label: 'Engineering & IT',
            fn: isEngineeringBookItem
        },
        kids: {
            label: 'Kids & Children',
            fn: isKidsBookItem
        },
        history: {
            label: 'History',
            fn: isHistoryBookItem
        },
        fiction_novels: {
            label: 'Fiction & Novels',
            fn: isFictionNovelItem
        },
        novels_literature: {
            label: 'Fiction & Novels',
            fn: isFictionNovelItem
        },
        free_pdfs: {
            label: 'Free Study PDFs',
            fn: (item) => Boolean(parseFloat(item.price) === 0 || item.is_free || item.has_pdf)
        }
    };

    const meta = categoryMeta[shelfKey];
    if (!meta) {
        filterShelfSection('all');
        return;
    }

    const matched = source.filter(meta.fn);
    allShelfSections.forEach(sec => sec.classList.add('hidden'));

    if (searchSection && searchGrid) {
        if (searchTitle) {
            searchTitle.innerHTML = `<i class="fa-solid fa-layer-group text-blue-600"></i> <span>${meta.label} (${matched.length} ${matched.length === 1 ? 'book' : 'books'})</span>`;
        }
        if (searchSubtitle) {
            searchSubtitle.textContent = `Showing verified listings in ${meta.label}`;
        }
        if (matched.length > 0) {
            searchGrid.innerHTML = matched.map(item => createBookCardHtml(item)).join('');
        } else {
            searchGrid.innerHTML = `
                <div class="col-span-full p-8 text-center bg-white rounded-2xl border border-dashed border-slate-300">
                    <p class="text-sm font-bold text-slate-700 mb-2">No books currently listed under ${meta.label}.</p>
                    <button type="button" onclick="filterShelfSection('all')" class="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold cursor-pointer">
                        Show All Books
                    </button>
                </div>
            `;
        }
        searchSection.classList.remove('hidden');
        searchSection.style.removeProperty('display');
        searchSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}

// Render Listings Feed with Image display & Favourites
function renderListings(listings) {
    const container = document.getElementById('listings-container');
    if (!container) return;

    // Keep shelves synced
    renderShelves(STATE.allListings && STATE.allListings.length ? STATE.allListings : listings);

    if (!listings || listings.length === 0) {
        container.innerHTML = `
            <div class="col-span-full p-12 text-center bg-white rounded-2xl border border-dashed border-slate-300">
                <i class="fa-solid fa-book-open text-4xl text-slate-300 mb-3"></i>
                <p class="text-slate-600 font-medium">No book listings match your filter.</p>
                <button onclick="resetFilters()" class="mt-3 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold">Clear Filters</button>
            </div>
        `;
        return;
    }

    const nativeAd = STATE.ads.find(a => a.ad_type === 'native_feed');

    let html = '';
    listings.forEach((item, index) => {
        // Native Ad injection (formatted cleanly as a grid card)
        if (index === 4 && nativeAd) {
            html += `
                <div class="bg-gradient-to-br from-amber-50 to-orange-50 border border-amber-200 rounded-2xl p-4 shadow-xs hover:shadow-md transition-all flex flex-col justify-between h-full">
                    <div>
                        <div class="flex items-center justify-between mb-2">
                            <span class="bg-amber-500 text-white text-[10px] uppercase font-bold px-2 py-0.5 rounded-full">Sponsored Ad</span>
                            <span class="text-xs font-bold text-slate-800 truncate">${nativeAd.sponsor_name}</span>
                        </div>
                        <img src="${nativeAd.image_url}" class="w-full aspect-[3/4] object-cover rounded-xl shadow-xs mb-3">
                        <h4 class="text-sm font-bold text-slate-900 line-clamp-2">${nativeAd.headline}</h4>
                    </div>
                    <div class="mt-4 pt-3 border-t border-amber-200/60 flex justify-end">
                        <button onclick="trackAdClick(${nativeAd.id})" class="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-xl transition-colors">View Sponsor</button>
                    </div>
                </div>
            `;
        }

        html += createBookCardHtml(item);
    });

    container.innerHTML = html;
}

// Toggle Favorite for a Listing
async function toggleFavoriteListing(listingId) {
    if (!STATE.currentUser) {
        alert("Please sign in or select a profile to save favourites.");
        return;
    }

    try {
        const res = await fetch('/api/favorites/toggle/', {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ user_id: STATE.currentUser.id, listing_id: listingId })
        });
        const data = await res.json();
        // Update local listing state
        const item = STATE.listings.find(l => l.id === listingId);
        if (item) {
            item.is_favorited = data.is_favorited;
        }
        renderListings(STATE.listings);
    } catch (e) {
        console.error("Favorite toggle error:", e);
    }
}

// Toggle Favorites Only Filter
async function toggleFavoritesFilter() {
    STATE.favoritesOnly = !STATE.favoritesOnly;
    const btnText = document.getElementById('fav-filter-text');
    const btn = document.getElementById('favorites-filter-btn');

    if (STATE.favoritesOnly) {
        btn.classList.add('bg-rose-50', 'border-rose-300', 'text-rose-700');
        btnText.textContent = "Showing Favourites";
        try {
            const res = await fetch(`/api/favorites/user/${STATE.currentUser.id}/`, {
                headers: getAuthHeaders()
            });
            const favs = await res.json();
            const favListings = favs.map(f => {
                f.listing.is_favorited = true;
                return f.listing;
            });
            renderListings(favListings);
        } catch (e) {
            console.error(e);
        }
    } else {
        btn.classList.remove('bg-rose-50', 'border-rose-300', 'text-rose-700');
        btnText.textContent = "Favourites";
        applyFilters();
    }
}

function toggleAdvancedFilters() {
    const box = document.getElementById('advanced-filters-box');
    const arrow = document.getElementById('filter-arrow-icon');
    if (box) {
        const isHidden = box.classList.toggle('hidden');
        if (arrow) {
            arrow.style.transform = isHidden ? 'rotate(0deg)' : 'rotate(180deg)';
        }
    }
}

// Render Banner Ads
function renderAds() {
    const topAd = STATE.ads.find(a => a.ad_type === 'banner_top');
    const bottomAd = STATE.ads.find(a => a.ad_type === 'banner_bottom');

    const topContainer = document.getElementById('banner-top-ad');
    const bottomContainer = document.getElementById('banner-bottom-ad');

    if (topContainer && topAd) {
        topContainer.innerHTML = `
            <div class="bg-gradient-to-r from-blue-900 to-indigo-900 text-white p-2.5 rounded-xl shadow-xs flex items-center justify-between mb-3">
                <div class="flex items-center gap-2.5">
                    <span class="bg-emerald-500 text-[9px] uppercase font-extrabold px-1.5 py-0.5 rounded text-white tracking-wider">Ad</span>
                    <div>
                        <p class="text-xs font-bold leading-tight">${topAd.title}</p>
                        <p class="text-[11px] text-blue-100 line-clamp-1">${topAd.headline}</p>
                    </div>
                </div>
                <button onclick="trackAdClick(${topAd.id})" class="px-2.5 py-1 bg-white text-blue-900 text-xs font-bold rounded-lg hover:bg-blue-50">Explore</button>
            </div>
        `;
    }

    if (bottomContainer && bottomAd) {
        bottomContainer.innerHTML = `
            <div class="bg-red-700 text-white p-2 rounded-xl flex items-center justify-between shadow-xs">
                <div class="flex items-center gap-2">
                    <span class="bg-white text-red-700 text-[9px] font-extrabold px-1.5 py-0.5 rounded">Partner</span>
                    <p class="text-xs font-medium">${bottomAd.headline}</p>
                </div>
                <button onclick="trackAdClick(${bottomAd.id})" class="px-2 py-0.5 bg-yellow-400 text-slate-900 text-[11px] font-bold rounded hover:bg-yellow-300">Details</button>
            </div>
        `;
    }

    // Horizontal Ad Slot 1 (Middle - Shown only if active ad exists)
    const middleWrapper = document.getElementById('ad-slot-middle');
    const middleContainer = document.getElementById('ad-slot-middle-content');
    const middleAd = STATE.ads && STATE.ads.find(a => a.ad_type === 'banner_middle' || a.ad_type === 'banner_top');
    if (middleWrapper && middleContainer && middleAd) {
        middleWrapper.classList.remove('hidden');
        middleContainer.innerHTML = `
            <div class="w-full flex flex-col sm:flex-row items-center justify-between gap-3 p-1">
                <div class="flex items-center gap-3 text-left">
                    <span class="bg-blue-600 text-white text-[9px] uppercase font-black px-2 py-0.5 rounded tracking-wider shrink-0">Sponsored</span>
                    <div>
                        <p class="text-xs sm:text-sm font-extrabold text-slate-800 leading-tight">${middleAd.title || 'Student Academic Partner'}</p>
                        <p class="text-[11px] text-slate-500 line-clamp-1">${middleAd.headline || 'Exclusive discounts & verified study notes for Pakistani students.'}</p>
                    </div>
                </div>
                <button onclick="trackAdClick(${middleAd.id})" class="shrink-0 px-3 py-1.5 bg-blue-900 hover:bg-black text-white text-xs font-bold rounded-xl transition-colors shadow-xs">
                    Learn More →
                </button>
            </div>
        `;
    } else if (middleWrapper) {
        middleWrapper.classList.add('hidden');
    }

    // Horizontal Ad Slot 2 (Footer - Shown only if active ad exists)
    const footerWrapper = document.getElementById('ad-slot-footer');
    const footerContainer = document.getElementById('ad-slot-footer-content');
    const footerAd = STATE.ads && STATE.ads.find(a => a.ad_type === 'banner_footer' || a.ad_type === 'banner_bottom');
    if (footerWrapper && footerContainer && footerAd) {
        footerWrapper.classList.remove('hidden');
        footerContainer.innerHTML = `
            <div class="w-full flex flex-col sm:flex-row items-center justify-between gap-3 p-1">
                <div class="flex items-center gap-3 text-left">
                    <span class="bg-emerald-600 text-white text-[9px] uppercase font-black px-2 py-0.5 rounded tracking-wider shrink-0">Partner</span>
                    <div>
                        <p class="text-xs sm:text-sm font-extrabold text-slate-800 leading-tight">${footerAd.title || 'Verified Prep & Academy Partner'}</p>
                        <p class="text-[11px] text-slate-500 line-clamp-1">${footerAd.headline || 'Quality educational resources & exam preparation materials.'}</p>
                    </div>
                </div>
                <button onclick="trackAdClick(${footerAd.id})" class="shrink-0 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold rounded-xl transition-colors shadow-xs">
                    View Offer →
                </button>
            </div>
        `;
    } else if (footerWrapper) {
        footerWrapper.classList.add('hidden');
    }
}

async function trackAdClick(adId) {
    try {
        await fetch(`/api/ads/${adId}/click/`, { method: 'POST' });
        alert("Sponsor Offer: Thank you for viewing this student discount!");
    } catch (e) {
        console.error(e);
    }
}

// ==========================================
// BARCODE (ISBN) SCANNER, CAMERA & UPLOAD PROCESSING
// ==========================================

async function initBarcodeDetector() {
    if ('BarcodeDetector' in window) {
        try {
            const supported = await BarcodeDetector.getSupportedFormats();
            const preferred = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'];
            const formats = preferred.filter(f => supported.includes(f));
            if (formats.length > 0) {
                STATE.barcodeDetector = new BarcodeDetector({ formats });
            }
        } catch (e) {
            console.warn("BarcodeDetector setup error:", e);
        }
    }
}

// Pure JS EAN-13 / UPC Barcode Decoder Fallback
function decodeEan13Scanline(imgData, width) {
    if (!imgData || width < 100) return null;

    const gray = new Uint8Array(width);
    let sumGray = 0;
    for (let x = 0; x < width; x++) {
        const idx = x * 4;
        const g = (imgData[idx] * 299 + imgData[idx + 1] * 587 + imgData[idx + 2] * 114) / 1000;
        gray[x] = g;
        sumGray += g;
    }
    const threshold = sumGray / width;

    const runs = [];
    let curBit = gray[0] < threshold ? 1 : 0;
    let curLen = 0;
    for (let x = 0; x < width; x++) {
        const bit = gray[x] < threshold ? 1 : 0;
        if (bit === curBit) {
            curLen++;
        } else {
            runs.push({ bit: curBit, len: curLen });
            curBit = bit;
            curLen = 1;
        }
    }
    runs.push({ bit: curBit, len: curLen });

    if (runs.length < 59) return null;

    const L_CODES = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
    const G_CODES = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
    const R_CODES = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
    const FIRST_DIGIT_PARITY = [
        'LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG',
        'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'
    ];

    function matchPattern(fourRuns, moduleWidth, isRight) {
        let pattern = '';
        for (let r = 0; r < 4; r++) {
            const count = Math.max(1, Math.min(4, Math.round(fourRuns[r].len / moduleWidth)));
            pattern += String(fourRuns[r].bit).repeat(count);
        }
        if (pattern.length !== 7) return null;

        if (isRight) {
            const idx = R_CODES.indexOf(pattern);
            return idx !== -1 ? { digit: idx, parity: 'R' } : null;
        } else {
            let idx = L_CODES.indexOf(pattern);
            if (idx !== -1) return { digit: idx, parity: 'L' };
            idx = G_CODES.indexOf(pattern);
            if (idx !== -1) return { digit: idx, parity: 'G' };
            return null;
        }
    }

    for (let i = 1; i < runs.length - 58; i++) {
        if (runs[i].bit === 1 && runs[i + 1].bit === 0 && runs[i + 2].bit === 1) {
            const moduleWidth = (runs[i].len + runs[i + 1].len + runs[i + 2].len) / 3;
            if (moduleWidth < 0.5) continue;

            let idx = i + 3;
            const leftDigits = [];
            const leftParity = [];
            let valid = true;

            for (let d = 0; d < 6; d++) {
                if (idx + 3 >= runs.length) { valid = false; break; }
                const res = matchPattern([runs[idx], runs[idx + 1], runs[idx + 2], runs[idx + 3]], moduleWidth, false);
                if (!res) { valid = false; break; }
                leftDigits.push(res.digit);
                leftParity.push(res.parity);
                idx += 4;
            }
            if (!valid) continue;

            if (idx + 4 >= runs.length || runs[idx].bit !== 0 || runs[idx + 1].bit !== 1 || runs[idx + 2].bit !== 0 || runs[idx + 3].bit !== 1 || runs[idx + 4].bit !== 0) {
                continue;
            }
            idx += 5;

            const rightDigits = [];
            for (let d = 0; d < 6; d++) {
                if (idx + 3 >= runs.length) { valid = false; break; }
                const res = matchPattern([runs[idx], runs[idx + 1], runs[idx + 2], runs[idx + 3]], moduleWidth, true);
                if (!res) { valid = false; break; }
                rightDigits.push(res.digit);
                idx += 4;
            }
            if (!valid) continue;

            const parityStr = leftParity.join('');
            const firstDigit = FIRST_DIGIT_PARITY.indexOf(parityStr);
            if (firstDigit === -1) continue;

            const allDigits = [firstDigit, ...leftDigits, ...rightDigits];
            let sum = 0;
            for (let k = 0; k < 12; k++) {
                sum += allDigits[k] * (k % 2 === 0 ? 1 : 3);
            }
            const check = (10 - (sum % 10)) % 10;
            if (check === allDigits[12]) {
                return allDigits.join('');
            }
        }
    }
    return null;
}

function decodeBarcodeFromCanvas(canvas) {
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    const width = canvas.width;
    const height = canvas.height;
    const scanRows = [
        Math.floor(height * 0.5),
        Math.floor(height * 0.4),
        Math.floor(height * 0.6),
        Math.floor(height * 0.45),
        Math.floor(height * 0.55),
        Math.floor(height * 0.35),
        Math.floor(height * 0.65)
    ];

    for (const y of scanRows) {
        const imgData = ctx.getImageData(0, y, width, 1).data;
        const result = decodeEan13Scanline(imgData, width);
        if (result && result.length >= 12) {
            return result;
        }
    }
    return null;
}

// Toggle Live Camera Stream
async function toggleCameraScanner() {
    if (STATE.cameraStream) {
        stopCameraScanner();
        return;
    }

    const video = document.getElementById('scanner-video');
    const placeholder = document.getElementById('scanner-placeholder');
    const previewImg = document.getElementById('scanner-preview-img');
    const laser = document.getElementById('scanner-laser');
    const guide = document.getElementById('scanner-guide');
    const captureBtn = document.getElementById('capture-scan-btn');
    const resetBtn = document.getElementById('scanner-reset-btn');
    const cameraBtnText = document.getElementById('camera-btn-text');
    const cameraBtnIcon = document.getElementById('camera-btn-icon');
    const status = document.getElementById('scanner-status');
    const pulse = document.getElementById('scanner-pulse');
    const feedbackBadge = document.getElementById('scan-feedback-badge');

    if (feedbackBadge) feedbackBadge.classList.add('hidden');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (status) {
            status.innerHTML = `<span class="text-rose-600 font-bold"><i class="fa-solid fa-circle-exclamation"></i> Camera API not supported in this browser. Please use photo upload or manual lookup!</span>`;
        }
        return;
    }

    if (status) {
        status.innerHTML = `<span class="text-blue-600 font-bold"><i class="fa-solid fa-spinner fa-spin"></i> Initializing camera stream...</span>`;
    }

    try {
        const constraints = {
            video: {
                facingMode: { ideal: 'environment' },
                width: { ideal: 1280 },
                height: { ideal: 720 }
            }
        };

        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        STATE.cameraStream = stream;

        if (video) {
            video.srcObject = stream;
            video.classList.remove('hidden');
            await video.play().catch(e => console.warn("Video play error:", e));
        }

        if (placeholder) placeholder.classList.add('hidden');
        if (previewImg) previewImg.classList.add('hidden');
        if (laser) laser.classList.remove('hidden');
        if (guide) guide.classList.remove('hidden');
        if (captureBtn) captureBtn.classList.remove('hidden');
        if (resetBtn) resetBtn.classList.remove('hidden');

        if (cameraBtnText) cameraBtnText.textContent = "Stop Camera";
        if (cameraBtnIcon) cameraBtnIcon.className = "fa-solid fa-video-slash";
        if (pulse) pulse.className = "w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse shrink-0";
        if (status) {
            status.innerHTML = `<span class="text-emerald-700 font-bold"><i class="fa-solid fa-circle-dot"></i> Live camera active. Align ISBN barcode inside target frame.</span>`;
        }

        if (!STATE.barcodeDetector && 'BarcodeDetector' in window) {
            await initBarcodeDetector();
        }

        startLiveScanningLoop();
    } catch (err) {
        console.warn("Camera access failed:", err);
        if (status) {
            status.innerHTML = `<span class="text-amber-700 font-bold"><i class="fa-solid fa-triangle-exclamation"></i> Camera not accessible (${err.name || 'Permission denied'}). Use photo upload or test barcodes below!</span>`;
        }
        if (pulse) pulse.className = "w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0";
    }
}
window.toggleCameraScanner = toggleCameraScanner;

// Stop Live Camera Stream
function stopCameraScanner() {
    if (STATE.scanInterval) {
        clearInterval(STATE.scanInterval);
        STATE.scanInterval = null;
    }

    if (STATE.cameraStream) {
        STATE.cameraStream.getTracks().forEach(t => t.stop());
        STATE.cameraStream = null;
    }

    const video = document.getElementById('scanner-video');
    const placeholder = document.getElementById('scanner-placeholder');
    const previewImg = document.getElementById('scanner-preview-img');
    const laser = document.getElementById('scanner-laser');
    const guide = document.getElementById('scanner-guide');
    const captureBtn = document.getElementById('capture-scan-btn');
    const cameraBtnText = document.getElementById('camera-btn-text');
    const cameraBtnIcon = document.getElementById('camera-btn-icon');
    const status = document.getElementById('scanner-status');
    const pulse = document.getElementById('scanner-pulse');

    if (video) {
        video.srcObject = null;
        video.classList.add('hidden');
    }

    if (!previewImg || previewImg.classList.contains('hidden')) {
        if (placeholder) placeholder.classList.remove('hidden');
    }

    if (laser) laser.classList.add('hidden');
    if (guide) guide.classList.add('hidden');
    if (captureBtn) captureBtn.classList.add('hidden');

    if (cameraBtnText) cameraBtnText.textContent = "Start Live Camera";
    if (cameraBtnIcon) cameraBtnIcon.className = "fa-solid fa-video";
    if (pulse) pulse.className = "w-2.5 h-2.5 rounded-full bg-slate-400 shrink-0";
    if (status && (!previewImg || previewImg.classList.contains('hidden'))) {
        status.textContent = "Camera Off. Turn on camera, upload a photo, or enter ISBN below.";
    }

    STATE.torchOn = false;
    const torchBtn = document.getElementById('torch-btn');
    if (torchBtn) {
        torchBtn.classList.remove('bg-amber-400', 'text-slate-900');
    }
}
window.stopCameraScanner = stopCameraScanner;

// Continuous Background Frame Detection Loop
function startLiveScanningLoop() {
    if (STATE.scanInterval) {
        clearInterval(STATE.scanInterval);
    }

    STATE.scanInterval = setInterval(async () => {
        if (!STATE.cameraStream) {
            clearInterval(STATE.scanInterval);
            return;
        }

        const video = document.getElementById('scanner-video');
        if (!video || video.readyState < 2) return;

        // 1. Native BarcodeDetector (Chrome/Edge/Android)
        if (STATE.barcodeDetector) {
            try {
                const barcodes = await STATE.barcodeDetector.detect(video);
                if (barcodes && barcodes.length > 0) {
                    const rawVal = barcodes[0].rawValue || '';
                    const clean = rawVal.replace(/[^0-9X]/gi, '');
                    if (clean.length >= 10) {
                        onBarcodeDetected(clean, 'Live Camera');
                        return;
                    }
                }
            } catch (e) {}
        }

        // 2. Fallback Canvas Frame Analysis
        const canvas = document.getElementById('scanner-canvas');
        if (canvas) {
            try {
                canvas.width = Math.min(video.videoWidth || 640, 640);
                canvas.height = Math.min(video.videoHeight || 480, 480);
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                if (ctx) {
                    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                    const decoded = decodeBarcodeFromCanvas(canvas);
                    if (decoded && decoded.length >= 10) {
                        onBarcodeDetected(decoded, 'Live Camera (Canvas)');
                    }
                }
            } catch (e) {}
        }
    }, 280);
}

// Manual Capture & Scan Button
async function captureAndScanBarcode() {
    const video = document.getElementById('scanner-video');
    const canvas = document.getElementById('scanner-canvas');
    const status = document.getElementById('scanner-status');
    const feedbackBadge = document.getElementById('scan-feedback-badge');

    if (!video || video.readyState < 2) {
        if (status) {
            status.innerHTML = `<span class="text-amber-600 font-bold"><i class="fa-solid fa-triangle-exclamation"></i> Camera not ready yet. Please wait a moment.</span>`;
        }
        return;
    }

    if (status) {
        status.innerHTML = `<span class="text-blue-600 font-bold"><i class="fa-solid fa-spinner fa-spin"></i> Processing captured frame...</span>`;
    }

    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const previewImg = document.getElementById('scanner-preview-img');
    if (previewImg) {
        previewImg.src = canvas.toDataURL('image/jpeg', 0.85);
        previewImg.classList.remove('hidden');
        video.classList.add('hidden');
    }

    // Try BarcodeDetector
    if (!STATE.barcodeDetector && 'BarcodeDetector' in window) {
        await initBarcodeDetector();
    }

    if (STATE.barcodeDetector) {
        try {
            const barcodes = await STATE.barcodeDetector.detect(canvas);
            if (barcodes && barcodes.length > 0) {
                const detected = barcodes[0].rawValue.replace(/[^0-9X]/gi, '');
                if (detected.length >= 10) {
                    onBarcodeDetected(detected, 'Captured Frame');
                    return;
                }
            }
        } catch (e) {
            console.warn("Capture BarcodeDetector:", e);
        }
    }

    // Try canvas 1D decoder
    const decoded = decodeBarcodeFromCanvas(canvas);
    if (decoded && decoded.length >= 10) {
        onBarcodeDetected(decoded, 'Captured Frame');
        return;
    }

    if (status) {
        status.innerHTML = `<span class="text-amber-700 font-bold"><i class="fa-solid fa-circle-question"></i> No barcode detected in captured frame. Hold closer or enter ISBN manually.</span>`;
    }
    if (feedbackBadge) {
        feedbackBadge.className = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200";
        feedbackBadge.textContent = "Frame Captured (No Barcode)";
        feedbackBadge.classList.remove('hidden');
    }
    const input = document.getElementById('manual-isbn-input');
    if (input) input.focus();
}
window.captureAndScanBarcode = captureAndScanBarcode;

// Photo Upload Handler for Barcode & Book Photos
async function handleScanImageUpload(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;

    stopCameraScanner();

    const placeholder = document.getElementById('scanner-placeholder');
    const previewImg = document.getElementById('scanner-preview-img');
    const laser = document.getElementById('scanner-laser');
    const resetBtn = document.getElementById('scanner-reset-btn');
    const status = document.getElementById('scanner-status');
    const pulse = document.getElementById('scanner-pulse');
    const feedbackBadge = document.getElementById('scan-feedback-badge');

    if (placeholder) placeholder.classList.add('hidden');
    if (laser) laser.classList.remove('hidden');
    if (resetBtn) resetBtn.classList.remove('hidden');
    if (pulse) pulse.className = "w-2.5 h-2.5 rounded-full bg-blue-500 animate-pulse shrink-0";
    if (status) {
        status.innerHTML = `<span class="text-blue-600 font-bold"><i class="fa-solid fa-spinner fa-spin"></i> Reading uploaded barcode image (${file.name})...</span>`;
    }

    const reader = new FileReader();
    reader.onload = async (e) => {
        const dataUrl = e.target.result;
        if (previewImg) {
            previewImg.src = dataUrl;
            previewImg.classList.remove('hidden');
        }

        const img = new Image();
        img.onload = async () => {
            const canvas = document.getElementById('scanner-canvas');
            canvas.width = img.naturalWidth || img.width;
            canvas.height = img.naturalHeight || img.height;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(img, 0, 0);

            if (!STATE.barcodeDetector && 'BarcodeDetector' in window) {
                await initBarcodeDetector();
            }

            if (STATE.barcodeDetector) {
                try {
                    const barcodes = await STATE.barcodeDetector.detect(img);
                    if (barcodes && barcodes.length > 0) {
                        const clean = barcodes[0].rawValue.replace(/[^0-9X]/gi, '');
                        if (clean.length >= 10) {
                            onBarcodeDetected(clean, 'Uploaded Image');
                            return;
                        }
                    }
                } catch (err) {
                    console.warn("Uploaded image BarcodeDetector error:", err);
                }
            }

            const decoded = decodeBarcodeFromCanvas(canvas);
            if (decoded && decoded.length >= 10) {
                onBarcodeDetected(decoded, 'Uploaded Image');
                return;
            }

            const filenameMatch = file.name.match(/(97[89][0-9]{10}|[0-9]{10})/);
            if (filenameMatch) {
                onBarcodeDetected(filenameMatch[1], 'Image Filename');
                return;
            }

            if (laser) laser.classList.add('hidden');
            if (pulse) pulse.className = "w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0";
            if (status) {
                status.innerHTML = `<span class="text-amber-700 font-bold"><i class="fa-solid fa-triangle-exclamation"></i> Image loaded. Could not auto-detect barcode. Please enter ISBN printed on book.</span>`;
            }
            if (feedbackBadge) {
                feedbackBadge.className = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200";
                feedbackBadge.textContent = "Photo Ready (Manual ISBN needed)";
                feedbackBadge.classList.remove('hidden');
            }
            const input = document.getElementById('manual-isbn-input');
            if (input) input.focus();
        };
        img.src = dataUrl;
    };
    reader.readAsDataURL(file);
}
window.handleScanImageUpload = handleScanImageUpload;

// Reset Scanner View
function resetScannerView() {
    stopCameraScanner();

    const video = document.getElementById('scanner-video');
    const placeholder = document.getElementById('scanner-placeholder');
    const previewImg = document.getElementById('scanner-preview-img');
    const laser = document.getElementById('scanner-laser');
    const guide = document.getElementById('scanner-guide');
    const captureBtn = document.getElementById('capture-scan-btn');
    const resetBtn = document.getElementById('scanner-reset-btn');
    const status = document.getElementById('scanner-status');
    const pulse = document.getElementById('scanner-pulse');
    const feedbackBadge = document.getElementById('scan-feedback-badge');
    const fileInput = document.getElementById('scan-file-input');

    if (video) video.classList.add('hidden');
    if (previewImg) {
        previewImg.src = '';
        previewImg.classList.add('hidden');
    }
    if (placeholder) placeholder.classList.remove('hidden');
    if (laser) laser.classList.add('hidden');
    if (guide) guide.classList.add('hidden');
    if (captureBtn) captureBtn.classList.add('hidden');
    if (resetBtn) resetBtn.classList.add('hidden');
    if (feedbackBadge) feedbackBadge.classList.add('hidden');
    if (fileInput) fileInput.value = '';

    if (pulse) pulse.className = "w-2.5 h-2.5 rounded-full bg-slate-400 shrink-0";
    if (status) status.textContent = "Ready. Turn on camera, upload a photo, or enter an ISBN below.";
}
window.resetScannerView = resetScannerView;

// Callback when Barcode is identified
function onBarcodeDetected(isbn, source = 'Scanner') {
    stopCameraScanner();

    const laser = document.getElementById('scanner-laser');
    if (laser) laser.classList.add('hidden');

    const pulse = document.getElementById('scanner-pulse');
    if (pulse) pulse.className = "w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0";

    const feedbackBadge = document.getElementById('scan-feedback-badge');
    if (feedbackBadge) {
        feedbackBadge.className = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200";
        feedbackBadge.textContent = `Barcode Detected via ${source}`;
        feedbackBadge.classList.remove('hidden');
    }

    const status = document.getElementById('scanner-status');
    if (status) {
        status.innerHTML = `<span class="text-emerald-700 font-bold"><i class="fa-solid fa-circle-check"></i> Scanned: <span class="font-mono">${isbn}</span>! Comparing offers...</span>`;
    }

    const input = document.getElementById('manual-isbn-input');
    if (input) input.value = isbn;

    scanIsbnQuery(isbn);
}
window.onBarcodeDetected = onBarcodeDetected;

// Flashlight / Torch Controller
async function toggleTorch() {
    STATE.torchOn = !STATE.torchOn;
    const btn = document.getElementById('torch-btn');
    if (btn) {
        btn.classList.toggle('bg-amber-400', STATE.torchOn);
        btn.classList.toggle('text-slate-900', STATE.torchOn);
    }

    if (STATE.cameraStream) {
        const track = STATE.cameraStream.getVideoTracks()[0];
        if (track && track.getCapabilities) {
            const capabilities = track.getCapabilities();
            if (capabilities.torch) {
                try {
                    await track.applyConstraints({ advanced: [{ torch: STATE.torchOn }] });
                } catch (e) {
                    console.warn("Torch constraint error:", e);
                }
            }
        }
    }
}
window.toggleTorch = toggleTorch;

function quickCompareBook(isbn) {
    switchTab('scan');
    const input = document.getElementById('manual-isbn-input');
    if (input) input.value = isbn;
    scanIsbnQuery(isbn);
}
window.quickCompareBook = quickCompareBook;

// Query Scan API & Compare Seller Offers
async function scanIsbnQuery(isbn) {
    if (!isbn) {
        alert("Please enter or scan a valid ISBN.");
        return;
    }
    const cleanIsbn = String(isbn).trim().replace(/[^0-9X]/gi, '');
    if (!cleanIsbn) {
        alert("Please enter a valid numeric ISBN (10 or 13 digits).");
        return;
    }

    const input = document.getElementById('manual-isbn-input');
    if (input && input.value !== cleanIsbn) {
        input.value = cleanIsbn;
    }

    const resultBox = document.getElementById('scan-result-container');
    const loader = document.getElementById('scan-loader');
    const status = document.getElementById('scanner-status');
    const badge = document.getElementById('scan-feedback-badge');

    if (loader) loader.classList.remove('hidden');
    if (resultBox) resultBox.classList.add('hidden');
    if (status) {
        status.innerHTML = `<span class="text-blue-700 font-bold"><i class="fa-solid fa-spinner fa-spin"></i> Looking up ISBN: ${cleanIsbn}...</span>`;
    }
    if (badge) {
        badge.className = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-800 border border-blue-200";
        badge.textContent = `Querying: ${cleanIsbn}`;
        badge.classList.remove('hidden');
    }

    try {
        const res = await fetch(`/api/books/scan/?isbn=${encodeURIComponent(cleanIsbn)}`);
        const data = await res.json();
        if (loader) loader.classList.add('hidden');

        if (res.ok && data.book) {
            STATE.currentScanResult = data;
            if (status) {
                status.innerHTML = `<span class="text-emerald-700 font-bold"><i class="fa-solid fa-circle-check"></i> Found: ${data.book.title}</span>`;
            }
            if (badge) {
                badge.className = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200";
                badge.textContent = data.found_in_catalog ? 'Catalog Match' : 'Online Book Match';
                badge.classList.remove('hidden');
            }
            renderScanResult(data);
        } else {
            if (status) {
                status.innerHTML = `<span class="text-amber-700 font-bold"><i class="fa-solid fa-triangle-exclamation"></i> ${data.error || 'Book not found'}</span>`;
            }
            if (badge) {
                badge.className = "text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200";
                badge.textContent = 'Not Found';
                badge.classList.remove('hidden');
            }
            alert(data.error || "Book not found in database. You can enter details manually in the Sell tab!");
        }
    } catch (err) {
        console.error("Scan query error:", err);
        if (loader) loader.classList.add('hidden');
        if (status) {
            status.innerHTML = `<span class="text-rose-700 font-bold"><i class="fa-solid fa-circle-xmark"></i> Network error during book lookup.</span>`;
        }
        alert("Lookup failed. Please check network or enter manual ISBN.");
    }
}
window.scanIsbnQuery = scanIsbnQuery;

// Render Detailed Scan Results & Multi-Seller Comparison
function renderScanResult(data) {
    const resultBox = document.getElementById('scan-result-container');
    if (!resultBox) return;

    const book = data.book;
    const stats = data.price_stats || {};
    const listings = data.listings || [];

    resultBox.classList.remove('hidden');
    resultBox.innerHTML = `
        <div class="bg-white rounded-2xl border border-blue-100 p-5 sm:p-6 shadow-md transition-all">
            <!-- Header Bar -->
            <div class="flex items-center justify-between pb-3.5 border-b border-slate-100 mb-4">
                <span class="text-xs font-bold text-blue-700 uppercase tracking-wide flex items-center gap-1.5">
                    <i class="fa-solid fa-barcode text-sm"></i> Barcode Verified: <span class="font-mono">${book.isbn}</span>
                </span>
                <span class="text-[11px] bg-blue-50 text-blue-700 font-bold px-2.5 py-0.5 rounded-full border border-blue-200">
                    ${data.found_in_catalog ? 'Catalog Match' : 'Verified Metadata'}
                </span>
            </div>

            <!-- Book Details Card -->
            <div class="flex flex-col sm:flex-row gap-5">
                <img src="${book.cover_image || 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=300'}" 
                     alt="${book.title}"
                     class="w-28 sm:w-32 h-40 sm:h-44 object-cover rounded-xl shadow-md border border-slate-200 flex-shrink-0 self-center sm:self-start">
                <div class="flex-1 min-w-0">
                    <h3 class="font-black text-base sm:text-lg text-slate-900 leading-snug">${book.title}</h3>
                    <p class="text-xs text-slate-600 mt-1"><span class="font-bold text-slate-700">Author:</span> ${book.author || 'Unknown Author'}</p>
                    <p class="text-xs text-slate-500 mt-0.5"><span class="font-bold text-slate-700">Publisher:</span> ${book.publisher || 'N/A'}</p>
                    <p class="text-xs text-slate-500 mt-0.5"><span class="font-bold text-slate-700">Category:</span> ${book.category || 'General'}</p>
                    ${book.education_board && book.education_board !== 'General / None' ? `
                        <p class="text-xs text-slate-500 mt-0.5"><span class="font-bold text-slate-700">Board / Class:</span> ${book.education_board} (${book.grade_class || 'All'})</p>
                    ` : ''}

                    <!-- Price Comparison Stats Banner -->
                    ${stats.lowest_price ? `
                        <div class="mt-3.5 bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 rounded-xl p-3.5 flex items-center justify-between">
                            <div>
                                <span class="text-xs text-blue-900 font-extrabold block">Lowest Used Price</span>
                                <span class="text-lg font-black text-blue-900">Rs. ${parseFloat(stats.lowest_price).toFixed(0)}</span>
                            </div>
                            <div class="text-right">
                                <span class="text-[11px] text-slate-500 block">Retail: Rs. ${parseFloat(stats.retail_price || 0).toFixed(0)}</span>
                                <span class="text-xs font-black text-emerald-700 bg-emerald-100 px-2 py-0.5 rounded border border-emerald-300">Save ${stats.max_savings_percent}%</span>
                            </div>
                        </div>
                    ` : `
                        <div class="mt-3.5 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl p-3 text-xs flex items-center gap-2">
                            <i class="fa-solid fa-circle-info text-amber-600"></i>
                            <span>No active seller listings for this book currently. Be the first to list it!</span>
                        </div>
                    `}
                </div>
            </div>

            <!-- Price Comparison Table: Multiple sellers for same book -->
            <div class="mt-6 pt-5 border-t border-slate-100">
                <div class="flex items-center justify-between mb-3">
                    <h4 class="font-black text-xs uppercase tracking-wider text-slate-800 flex items-center gap-1.5">
                        <i class="fa-solid fa-users text-blue-600"></i> Available Seller Offers (${listings.length})
                    </h4>
                    <span class="text-[11px] text-slate-400">Sorted by lowest price</span>
                </div>

                ${listings.length > 0 ? `
                    <div class="space-y-2.5">
                        ${listings.map(l => {
                            const isFree = Boolean(l.is_free || parseFloat(l.price) === 0);
                            return `
                                <div class="p-3.5 bg-slate-50 hover:bg-blue-50/50 rounded-xl border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors">
                                    <div>
                                        <div class="flex items-center gap-2 flex-wrap">
                                            <span class="font-extrabold text-xs text-slate-900">${l.seller_name}</span>
                                            <span class="text-amber-500 font-bold text-xs">★ ${l.seller_rating}</span>
                                            <span class="text-[10px] bg-slate-200 text-slate-700 px-1.5 py-0.5 rounded font-bold">${l.condition}</span>
                                            ${isFree ? `<span class="text-[10px] bg-emerald-100 text-emerald-800 border border-emerald-300 px-1.5 py-0.5 rounded font-black">🎁 FREE DONATION</span>` : ''}
                                        </div>
                                        <p class="text-xs text-slate-500 mt-1 flex items-center gap-1">
                                            <i class="fa-solid fa-location-dot text-blue-600"></i> ${l.city} ${l.pickup_location ? `• ${l.pickup_location}` : ''}
                                        </p>
                                    </div>
                                    <div class="flex items-center justify-between sm:justify-end gap-3 pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-200">
                                        <div class="text-left sm:text-right">
                                            <span class="block text-base font-black ${isFree ? 'text-emerald-700' : 'text-blue-900'}">${isFree ? 'Rs. 0' : 'Rs. ' + parseFloat(l.price).toFixed(0)}</span>
                                            <span class="text-[10px] text-slate-400">${l.seller_reviews_count || 0} reviews</span>
                                        </div>
                                        <button onclick="openUnlockModal(${l.id})" class="px-4 py-2 ${isFree ? 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700' : 'bg-gradient-to-r from-blue-700 to-blue-600 hover:from-blue-800'} text-white rounded-xl text-xs font-extrabold shadow-sm transition-all flex items-center gap-1.5 active:scale-95">
                                            <i class="fa-solid fa-lock-open text-xs"></i>
                                            <span>${isFree ? 'Claim Free' : 'Unlock Contact'}</span>
                                        </button>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                ` : ''}

                <!-- CTA to List This Book: Sell vs Donate Free -->
                <div class="mt-4 pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                        <span class="text-xs font-extrabold text-slate-800 block">Have a copy of this book?</span>
                        <span class="text-[11px] text-slate-500">Choose whether to sell it or donate it free to a student.</span>
                    </div>
                    <div class="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
                        <button type="button" id="scan-sell-this-book-btn"
                                onclick="prefillSellForm('${String(book.isbn || '').replace(/[^0-9X]/gi, '')}', false)"
                                class="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-extrabold transition-all shadow-sm flex items-center justify-center gap-1.5 active:scale-95 cursor-pointer">
                            <span>💰 Sell This Book</span>
                        </button>
                        <button type="button" id="scan-donate-free-btn"
                                onclick="prefillSellForm('${String(book.isbn || '').replace(/[^0-9X]/gi, '')}', true)"
                                class="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-extrabold transition-all shadow-sm flex items-center justify-center gap-1.5 active:scale-95 cursor-pointer">
                            <span>🎁 Donate Free (Rs. 0)</span>
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `;

    resultBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
window.renderScanResult = renderScanResult;

// PAID CONTACT UNLOCK MODAL (Phase 1 Sandbox & Free Trial System)
function openUnlockModal(listingId) {
    let listing = (STATE.allListings && STATE.allListings.find(l => l.id === listingId))
               || (STATE.listings && STATE.listings.find(l => l.id === listingId))
               || (STATE.aiRecommendations && STATE.aiRecommendations.find(l => l.id === listingId))
               || (STATE.currentScanResult && STATE.currentScanResult.listings && STATE.currentScanResult.listings.find(l => l.id === listingId));
    if (!listing) return;

    if (STATE.currentUser && STATE.currentUser.id === listing.seller_id) {
        alert("You cannot unlock contact for your own book listing!");
        return;
    }

    if (listing.status === 'sold') {
        alert("This book listing has already been marked as SOLD by the seller.");
        return;
    }

    STATE.activeListingForUnlock = listing;

    const modal = document.getElementById('unlock-modal');
    if (!modal) return;

    const isFree = Boolean(listing.is_free || parseFloat(listing.price) === 0);

    document.getElementById('modal-book-title').textContent = listing.book.title;
    document.getElementById('modal-book-price').textContent = isFree ? "Rs. 0 (Free Community Donation)" : `Rs. ${parseFloat(listing.price).toFixed(0)}`;
    document.getElementById('modal-seller-name').textContent = listing.seller_name;
    document.getElementById('modal-seller-city').textContent = `${listing.city} (${listing.pickup_location || 'Campus / Pickup'})`;

    const sellerRatingPill = document.getElementById('modal-seller-rating-pill');
    if (sellerRatingPill) {
        const ratingVal = listing.seller_rating || (listing.seller && listing.seller.rating) || 5.0;
        const reviewsCount = listing.seller_total_reviews || (listing.seller && listing.seller.total_reviews) || 0;
        sellerRatingPill.innerHTML = `★ ${parseFloat(ratingVal).toFixed(1)} <span class="font-normal text-[9px] text-amber-700">(${reviewsCount} reviews)</span>`;
    }

    const pdfWrapper = document.getElementById('modal-pdf-download-wrapper');
    const pdfBtn = document.getElementById('modal-pdf-download-btn');
    if (pdfWrapper && pdfBtn) {
        if (Boolean(listing.has_pdf)) {
            pdfBtn.href = listing.pdf_url || `/api/listings/${listing.id}/download-pdf/`;
            pdfWrapper.classList.remove('hidden');
        } else {
            pdfWrapper.classList.add('hidden');
        }
    }

    const errBanner = document.getElementById('unlock-error-banner');
    if (errBanner) {
        errBanner.classList.add('hidden');
        errBanner.classList.remove('flex');
        errBanner.style.setProperty('display', 'none', 'important');
    }
    const errMsg = document.getElementById('unlock-error-message');
    if (errMsg) errMsg.textContent = '';

    document.getElementById('unlock-payment-section').classList.remove('hidden');
    document.getElementById('unlock-result-section').classList.add('hidden');

    // 2 Free Contact Unlocks Trial Rule (Rs. 0 for first 2 unlocks, Rs. 50 from 3rd onward)
    const unlocksUsed = parseInt(STATE.currentUser?.trial_unlocks_used ?? STATE.currentUser?.unlocks_bought_count ?? 0, 10);
    const freeRemaining = STATE.currentUser ? (STATE.currentUser.free_trial_remaining !== undefined ? STATE.currentUser.free_trial_remaining : Math.max(0, 2 - unlocksUsed)) : 2;
    const isFreeTrial = STATE.currentUser ? ((STATE.currentUser.is_free_trial_eligible !== undefined) ? STATE.currentUser.is_free_trial_eligible : (freeRemaining > 0)) : true;
    STATE.isFreeTrialActive = isFreeTrial;

    const trialBanner = document.getElementById('unlock-trial-banner');
    const trialIcon = document.getElementById('unlock-trial-icon');
    const trialBadge = document.getElementById('unlock-trial-badge');
    const trialText = document.getElementById('unlock-trial-text');
    const guaranteeBanner = document.getElementById('unlock-guarantee-banner');
    const paymentMethodsWrapper = document.getElementById('unlock-payment-methods-wrapper');
    const payBtn = document.getElementById('pay-submit-btn');
    const payIcon = document.getElementById('pay-submit-icon');
    const payText = document.getElementById('pay-submit-btn-text');
    const feeDisplay = document.getElementById('modal-fee-display');

    if (isFreeTrial) {
        // Unlock #1 and #2: Free Trial Promotion
        if (trialBanner) {
            trialBanner.className = "bg-emerald-50 border border-emerald-300 rounded-xl p-3 mb-3 flex items-start gap-2.5 transition-all";
        }
        if (trialIcon) {
            trialIcon.className = "fa-solid fa-gift text-emerald-600 text-sm mt-0.5 shrink-0";
        }
        if (trialBadge) {
            trialBadge.className = "block text-emerald-950 font-bold";
            trialBadge.textContent = `Free Trial Unlock (${freeRemaining} of 2 remaining)`;
        }
        if (trialText) {
            trialText.className = "text-[10px] text-emerald-800 mt-0.5 block";
            trialText.textContent = "Enjoy your first 2 contact unlocks 100% FREE! Instant one-click reveal with zero payment gateway deduction needed.";
        }
        if (guaranteeBanner) {
            guaranteeBanner.classList.add('hidden');
        }
        if (paymentMethodsWrapper) {
            paymentMethodsWrapper.classList.add('hidden');
        }
        if (feeDisplay) {
            feeDisplay.textContent = "Rs. 0 (Free)";
        }
        if (payBtn) {
            payBtn.className = "w-full py-3 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white rounded-xl text-xs font-extrabold shadow-md flex items-center justify-center gap-2 transition-all";
            if (payIcon) payIcon.className = "fa-solid fa-gift";
            if (payText) payText.textContent = "Unlock Contact Free (Rs. 0)";
        }
    } else {
        // Unlock #3 onward: Rs. 50 Refundable Security Fee
        if (trialBanner) {
            trialBanner.className = "bg-blue-50 border border-blue-200 rounded-xl p-3 mb-3 flex items-start gap-2.5 transition-all text-blue-900";
        }
        if (trialIcon) {
            trialIcon.className = "fa-solid fa-circle-info text-blue-600 text-sm mt-0.5 shrink-0";
        }
        if (trialBadge) {
            trialBadge.className = "block text-blue-950 font-bold";
            trialBadge.textContent = "Refundable Security Fee (Rs. 50)";
        }
        if (trialText) {
            trialText.className = "text-[10px] text-blue-800 mt-0.5 block";
            trialText.textContent = "You have used your 2 free contact unlocks. A Rs. 50 refundable security fee applies from the 3rd unlock onward.";
        }
        if (guaranteeBanner) {
            guaranteeBanner.classList.remove('hidden');
        }
        if (paymentMethodsWrapper) {
            paymentMethodsWrapper.classList.remove('hidden');
        }
        if (feeDisplay) {
            feeDisplay.textContent = `Rs. ${(STATE.platformFee || 50).toFixed(0)}`;
        }
        if (payBtn) {
            payBtn.className = "w-full py-3 bg-gradient-to-r from-blue-700 to-blue-600 hover:from-blue-800 hover:to-blue-700 text-white rounded-xl text-xs font-extrabold shadow-md flex items-center justify-center gap-2 transition-all";
            if (payIcon) payIcon.className = "fa-solid fa-lock-open";
            if (payText) payText.textContent = `Pay Rs. ${(STATE.platformFee || 50).toFixed(0)} & Unlock Contact`;
        }

        // Generate and set unique Challan #
        const challanId = 'BZ-' + Math.floor(1000 + Math.random() * 9000);
        STATE.currentChallanId = challanId;
        const challanEl = document.getElementById('unlock-challan-id');
        if (challanEl) challanEl.textContent = challanId;

        // Reset promo coupon input and state
        STATE.appliedCouponCode = null;
        const couponInput = document.getElementById('unlock-coupon-input');
        if (couponInput) couponInput.value = '';
        const couponStatus = document.getElementById('unlock-coupon-status');
        if (couponStatus) couponStatus.classList.add('hidden');

        selectPaymentMethod(STATE.selectedPaymentMethod || 'wallet');
    }

    modal.classList.remove('hidden');
}

function closeUnlockModal() {
    const modal = document.getElementById('unlock-modal');
    if (modal) modal.classList.add('hidden');
    const errBanner = document.getElementById('unlock-error-banner');
    if (errBanner) {
        errBanner.classList.add('hidden');
        errBanner.classList.remove('flex');
        errBanner.style.setProperty('display', 'none', 'important');
    }
    const errMsg = document.getElementById('unlock-error-message');
    if (errMsg) errMsg.textContent = '';
    STATE.appliedCouponCode = null;
}
window.closeUnlockModal = closeUnlockModal;

// Student Promo Coupon Verification (Option A: 100% Fee Waiver)
function applyPromoCoupon() {
    const input = document.getElementById('unlock-coupon-input');
    const code = (input ? input.value : '').trim().toUpperCase();
    const validCodes = ['BOOKZYFREE', 'IUB100', 'FREE50', 'STUDENTFREE', 'WELCOME50'];
    const statusBox = document.getElementById('unlock-coupon-status');
    const statusText = document.getElementById('unlock-coupon-status-text');
    const feeDisplay = document.getElementById('modal-fee-display');
    const challanAmount = document.getElementById('unlock-challan-amount');
    const payBtn = document.getElementById('pay-submit-btn');
    const payText = document.getElementById('pay-submit-btn-text');
    const errBanner = document.getElementById('unlock-error-banner');
    const errMsg = document.getElementById('unlock-error-message');

    if (errBanner) {
        errBanner.classList.add('hidden');
        errBanner.classList.remove('flex');
        errBanner.style.setProperty('display', 'none', 'important');
    }

    if (!code) {
        if (errBanner && errMsg) {
            errMsg.textContent = "Please enter a valid coupon code (e.g. BOOKZYFREE, IUB100, FREE50).";
            errBanner.classList.remove('hidden');
            errBanner.classList.add('flex');
            errBanner.style.setProperty('display', 'flex', 'important');
        }
        return;
    }

    if (validCodes.includes(code)) {
        STATE.appliedCouponCode = code;
        if (statusBox && statusText) {
            statusText.textContent = `Coupon '${code}' Applied: 100% Fee Waived (Rs. 0 Due)!`;
            statusBox.classList.remove('hidden');
        }
        if (feeDisplay) feeDisplay.textContent = "Rs. 0 (Free Coupon)";
        if (challanAmount) challanAmount.textContent = "Rs. 0 (Waived)";
        if (payBtn) {
            payBtn.className = "w-full py-3 bg-gradient-to-r from-purple-700 to-indigo-700 hover:from-purple-800 hover:to-indigo-800 text-white rounded-xl text-xs font-extrabold shadow-md flex items-center justify-center gap-2 transition-all";
            if (payText) payText.textContent = `Unlock Contact Free (${code} Applied)`;
        }
    } else {
        STATE.appliedCouponCode = null;
        if (statusBox) statusBox.classList.add('hidden');
        if (errBanner && errMsg) {
            errMsg.textContent = "Invalid or expired promo coupon code.";
            errBanner.classList.remove('hidden');
            errBanner.classList.add('flex');
            errBanner.style.setProperty('display', 'flex', 'important');
        }
    }
}
window.applyPromoCoupon = applyPromoCoupon;

function selectPaymentMethod(method) {
    STATE.selectedPaymentMethod = method;
    document.querySelectorAll('.pay-tab').forEach(t => {
        if (t.getAttribute('data-method') === method) {
            t.classList.add('border-blue-600', 'bg-blue-50', 'text-blue-800');
            t.classList.remove('border-slate-200', 'bg-white', 'text-slate-600');
        } else {
            t.classList.remove('border-blue-600', 'bg-blue-50', 'text-blue-800');
            t.classList.add('border-slate-200', 'bg-white', 'text-slate-600');
        }
    });

    const infoBox = document.getElementById('payment-method-details');
    if (!infoBox) return;

    const payBtn = document.getElementById('pay-submit-btn');
    const payText = document.getElementById('pay-submit-btn-text');
    const payIcon = document.getElementById('pay-submit-icon');

    if (method === 'wallet') {
        const bal = parseFloat(STATE.currentUser?.wallet_balance || 0);
        const hasEnough = bal >= 50;
        infoBox.innerHTML = `
            <div class="space-y-2 p-3 bg-amber-50/80 border border-amber-200 rounded-xl text-xs text-amber-950">
                <div class="flex items-center justify-between">
                    <span class="font-bold flex items-center gap-1.5">
                        <i class="fa-solid fa-wallet text-amber-600"></i> Available Refundable Wallet:
                    </span>
                    <span class="font-black font-mono text-sm ${hasEnough ? 'text-emerald-700' : 'text-rose-700'}">Rs. ${bal.toFixed(0)}</span>
                </div>
                ${hasEnough ? `
                    <p class="text-[11px] text-amber-900 leading-tight">
                        ✅ Sufficient balance. Exactly <strong>Rs. 50</strong> will be deducted as a refundable security deposit. If the deal is not done, Rs. 50 is automatically refunded back to your wallet.
                    </p>
                ` : `
                    <p class="text-[11px] text-rose-700 font-bold leading-tight">
                        ⚠️ Insufficient wallet balance — use a Free Promo Coupon or JazzCash / Easypaisa / NayaPay below
                    </p>
                `}
            </div>
        `;
        if (payBtn) {
            if (hasEnough) {
                payBtn.disabled = false;
                payBtn.className = "w-full py-3 bg-gradient-to-r from-amber-600 to-amber-700 hover:from-amber-700 hover:to-amber-800 text-white rounded-xl text-xs font-extrabold shadow-md flex items-center justify-center gap-2 transition-all cursor-pointer";
                if (payIcon) payIcon.className = "fa-solid fa-wallet";
                if (payText) payText.textContent = "Pay via Refundable Wallet (Rs. 50)";
            } else {
                payBtn.disabled = true;
                payBtn.className = "w-full py-3 bg-slate-200 text-slate-500 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-not-allowed";
                if (payIcon) payIcon.className = "fa-solid fa-ban";
                if (payText) payText.textContent = `Insufficient Wallet Balance (Rs. ${bal.toFixed(0)})`;
            }
        }
        return;
    }

    const defaultPhone = (STATE.currentUser && STATE.currentUser.phone_number) ? STATE.currentUser.phone_number : '';
    let providerName = method === 'easypaisa' ? 'Easypaisa' : (method === 'nayapay_sadapay' ? 'NayaPay / SadaPay' : 'JazzCash');

    infoBox.innerHTML = `
        <div class="space-y-2.5">
            <div class="p-2.5 bg-blue-50 border border-blue-200 rounded-xl text-[11px] text-blue-900">
                <span class="font-bold block text-blue-950">📌 Payment Instructions (Rs. 50):</span>
                <span>Send Rs. 50 via ${providerName} as a Refundable Contact Security Deposit to Bookzy AI (<strong>03017654321</strong>) using Challan Ref <strong>${STATE.currentChallanId || 'BZ-0000'}</strong>.</span>
            </div>
            <div>
                <label class="block text-xs font-semibold text-slate-700 mb-1">Sender Mobile Number (11 Digits) *</label>
                <input type="text" id="pay-account-input" placeholder="03XXXXXXXXX" maxlength="11" value="${defaultPhone}" 
                       class="w-full text-xs p-2.5 rounded-lg border border-slate-300 focus:ring-2 focus:ring-blue-500 focus:outline-none font-mono">
            </div>
            <div>
                <div class="flex items-center justify-between mb-1">
                    <label class="text-xs font-semibold text-slate-700">Transaction ID (TID) *</label>
                    <span class="text-[10px] text-rose-600 font-bold">Mandatory (11 Digits)</span>
                </div>
                <input type="text" id="pay-tid-input" placeholder="e.g. 10492837492" maxlength="11"
                       class="w-full text-xs p-2.5 rounded-lg border border-slate-300 focus:ring-2 focus:ring-blue-500 focus:outline-none font-mono">
                <p class="text-[10px] text-slate-500 mt-1">Enter the 11-digit TID from your payment confirmation SMS. Zero bypass without verified payment.</p>
            </div>
            <div class="p-2 bg-emerald-50 border border-emerald-200 rounded-xl flex items-start gap-2 text-[10px] text-emerald-800">
                <i class="fa-solid fa-shield-halved text-emerald-600 text-xs mt-0.5 shrink-0"></i>
                <div class="leading-tight">
                    <strong class="font-bold block text-emerald-900">🔒 Trust & Security Guarantee</strong>
                    <span>Never share your PIN. If no deal is finalized with seller, Rs. 50 is auto-refunded to your wallet.</span>
                </div>
            </div>
        </div>
    `;

    if (payBtn) {
        payBtn.disabled = false;
        payBtn.className = "w-full py-3 bg-gradient-to-r from-blue-700 to-blue-600 hover:from-blue-800 hover:to-blue-700 text-white rounded-xl text-xs font-extrabold shadow-md flex items-center justify-center gap-2 transition-all cursor-pointer";
        if (payIcon) payIcon.className = "fa-solid fa-lock-open";
        if (payText) payText.textContent = `Pay Rs. ${(STATE.platformFee || 50).toFixed(0)} & Unlock Contact`;
    }
}

// Submit Payment & Unlock Contact
async function submitPaymentUnlock() {
    if (!STATE.activeListingForUnlock) return;
    if (!STATE.currentUser) {
        closeUnlockModal();
        openAuthModal('login');
        return;
    }

    const isFree = Boolean(STATE.isFreeTrialActive);
    const hasCoupon = Boolean(STATE.appliedCouponCode);
    const method = hasCoupon ? 'coupon' : (isFree ? 'free_trial' : (STATE.selectedPaymentMethod || 'wallet'));

    const errBanner = document.getElementById('unlock-error-banner');
    const errMsg = document.getElementById('unlock-error-message');
    if (errBanner) {
        errBanner.classList.add('hidden');
        errBanner.classList.remove('flex');
        errBanner.style.setProperty('display', 'none', 'important');
    }
    if (errMsg) errMsg.textContent = '';

    // Frontend strict validation before submission
    if (!isFree && !hasCoupon) {
        if (method === 'wallet') {
            const bal = parseFloat(STATE.currentUser?.wallet_balance || 0);
            if (bal < 50) {
                if (errBanner && errMsg) {
                    errMsg.textContent = "Insufficient wallet balance — use a Free Promo Coupon or JazzCash / Easypaisa / NayaPay below";
                    errBanner.classList.remove('hidden');
                    errBanner.classList.add('flex');
                    errBanner.style.setProperty('display', 'flex', 'important');
                }
                return;
            }
        } else {
            const accInput = document.getElementById('pay-account-input');
            const rawSender = (accInput ? accInput.value : '').trim();
            let senderDigits = rawSender.replace(/\D/g, '');
            if (senderDigits.startsWith('92') && senderDigits.length === 12) {
                senderDigits = '0' + senderDigits.substring(2);
            }
            if (senderDigits.length !== 11 || !senderDigits.startsWith('03')) {
                if (errBanner && errMsg) {
                    errMsg.textContent = "Please enter a valid 11-digit Pakistani sender mobile number (03XXXXXXXXX).";
                    errBanner.classList.remove('hidden');
                    errBanner.classList.add('flex');
                    errBanner.style.setProperty('display', 'flex', 'important');
                }
                return;
            }

            const tidInput = document.getElementById('pay-tid-input');
            const rawTid = (tidInput ? tidInput.value : '').trim();
            const tidDigits = rawTid.replace(/\D/g, '');
            if (tidDigits.length !== 11 || !/^\d{11}$/.test(rawTid)) {
                if (errBanner && errMsg) {
                    errMsg.textContent = "Please enter a valid 11-digit Transaction ID (TID) from your payment receipt SMS.";
                    errBanner.classList.remove('hidden');
                    errBanner.classList.add('flex');
                    errBanner.style.setProperty('display', 'flex', 'important');
                }
                return;
            }
        }
    }

    const btn = document.getElementById('pay-submit-btn');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1.5"></i> Verifying & Unlocking...`;
    }

    try {
        if (!STATE.authToken) {
            closeUnlockModal();
            openAuthModal('login');
            return;
        }

        const tidInput = document.getElementById('pay-tid-input');
        const tidVal = tidInput ? tidInput.value.trim() : '';
        const accInput = document.getElementById('pay-account-input');
        const accVal = accInput ? accInput.value.trim() : (STATE.currentUser.phone_number || '');

        const payload = {
            listing_id: STATE.activeListingForUnlock.id,
            buyer_id: STATE.currentUser.id,
            user_id: STATE.currentUser.id,
            coupon_code: STATE.appliedCouponCode || '',
            payment_method: method,
            gateway: method,
            amount: (isFree || hasCoupon) ? 0 : (STATE.platformFee || 50),
            account_number: (isFree || hasCoupon) ? '' : accVal,
            transaction_id: hasCoupon ? (`CPN-${STATE.appliedCouponCode}`) : (method === 'wallet' ? `WAL-${Date.now()}` : tidVal),
            tid: tidVal
        };

        let res = await fetch('/api/unlocks/request/', {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(payload)
        });

        let data = await res.json();

        if (!res.ok && (res.status === 401 || res.status === 403) && (data?.detail === "Invalid token." || data?.error === "Invalid token.")) {
            closeUnlockModal();
            openAuthModal('login', 'Please re-confirm your sign-in to complete unlocking seller contact.');
            return;
        }

        if (btn) {
            btn.disabled = false;
            if (isFree || hasCoupon) {
                btn.innerHTML = `<i class="fa-solid fa-gift mr-1.5"></i> Unlock Contact Free (Rs. 0)`;
            } else {
                btn.innerHTML = `<i class="fa-solid fa-lock-open mr-1.5"></i> Pay Rs. ${(STATE.platformFee || 50).toFixed(0)} & Unlock Contact`;
            }
        }

        if (res.ok) {
            // Update local user state immediately
            if (data.trial_info) {
                if (typeof data.trial_info.unlocks_used === 'number') {
                    STATE.currentUser.trial_unlocks_used = data.trial_info.unlocks_used;
                    STATE.currentUser.unlocks_bought_count = data.trial_info.unlocks_used;
                }
                if (typeof data.trial_info.free_remaining === 'number') {
                    STATE.currentUser.free_trial_remaining = data.trial_info.free_remaining;
                }
                if (typeof data.trial_info.is_free_trial === 'boolean') {
                    STATE.currentUser.is_free_trial_eligible = data.trial_info.is_free_trial;
                }
            } else {
                STATE.currentUser.trial_unlocks_used = (STATE.currentUser.trial_unlocks_used || 0) + 1;
                STATE.currentUser.unlocks_bought_count = (STATE.currentUser.unlocks_bought_count || 0) + 1;
                STATE.currentUser.free_trial_remaining = Math.max(0, 2 - STATE.currentUser.trial_unlocks_used);
                STATE.currentUser.is_free_trial_eligible = STATE.currentUser.free_trial_remaining > 0;
            }

            // If wallet was deducted, update wallet balance locally
            if (method === 'wallet') {
                const curBal = parseFloat(STATE.currentUser.wallet_balance ?? 0);
                STATE.currentUser.wallet_balance = Math.max(0, curBal - 50);
            }

            showUnlockedContactResult(data);

            // Background refresh authenticated user profile from database
            try {
                const userRes = await fetch('/api/auth/me/', { headers: getAuthHeaders() });
                if (userRes.ok) {
                    STATE.currentUser = await userRes.json();
                    savePersistentAuth(STATE.currentUser, getStoredAuthToken());
                }
            } catch (e) {
                console.warn("Background user refresh notice:", e);
            }
            updateUserUI();
        } else {
            const errText = data.error || data.detail || data.message || "Payment verification failed. Please check your TID or details.";
            console.error("Unlock error from server:", data);
            if (errBanner && errMsg) {
                errMsg.textContent = errText;
                errBanner.classList.remove('hidden');
                errBanner.classList.add('flex');
                errBanner.style.setProperty('display', 'flex', 'important');
            } else {
                alert(errText);
            }
        }
    } catch (err) {
        console.error("Payment unlock network error:", err);
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-lock-open mr-1.5"></i> Pay Rs. ${(STATE.platformFee || 50).toFixed(0)} & Unlock Contact`;
        }
        if (errBanner && errMsg) {
            errMsg.textContent = err?.message ? `Network error: ${err.message}` : "Payment verification error. Please try again.";
            errBanner.classList.remove('hidden');
            errBanner.classList.add('flex');
            errBanner.style.setProperty('display', 'flex', 'important');
        } else {
            alert("Payment network error.");
        }
    }
}

function showUnlockedContactResult(data) {
    document.getElementById('unlock-payment-section').classList.add('hidden');
    const resultSec = document.getElementById('unlock-result-section');
    resultSec.classList.remove('hidden');

    const sc = data.seller_contact || {};
    const unlock = data.unlock || {};
    const isCoupon = unlock.payment_method === 'coupon' || Boolean(STATE.appliedCouponCode);
    const isWallet = unlock.payment_method === 'wallet' || (unlock.transaction_id && String(unlock.transaction_id).startsWith('WAL'));
    const isFreeTrial = (parseFloat(unlock.fee_amount || 0) === 0 && !isCoupon) || unlock.payment_method === 'free_trial';

    let statusPill = `✅ PAID (TID Verified)`;
    if (isCoupon) {
        statusPill = `✅ PAID (Free Coupon)`;
    } else if (isWallet) {
        statusPill = `✅ PAID (Wallet)`;
    } else if (isFreeTrial) {
        statusPill = `✅ PAID (Free Trial)`;
    }

    const cleanPhone = (sc.phone_number || '').replace(/\D/g, '').replace(/^0+/, '');
    const waLink = sc.whatsapp_link || (cleanPhone ? `https://wa.me/92${cleanPhone}?text=Assalam-o-Alaikum%20${encodeURIComponent(sc.full_name || 'Seller')},%20I%20am%20interested%20in%20your%20book%20on%20Bookzy%20AI.` : '#');

    resultSec.innerHTML = `
        <div class="text-center py-2">
            <div class="w-12 h-12 bg-emerald-100 text-emerald-700 rounded-full flex items-center justify-center mx-auto mb-2 text-xl shadow-xs ring-4 ring-emerald-50">
                <i class="fa-solid fa-check"></i>
            </div>
            <h4 class="font-extrabold text-slate-900 text-base">Contact Unlocked & Added to Cart!</h4>
            <div class="inline-block px-3 py-1 bg-emerald-50 border border-emerald-200 rounded-full text-[11px] font-black text-emerald-800 mt-1 shadow-2xs">
                ${statusPill}
            </div>
            <p class="text-[10px] text-slate-500 mt-1">Ref: ${unlock.transaction_id || 'BZ-TXN'}</p>
        </div>

        <div class="bg-blue-50/80 border border-blue-200 rounded-2xl p-4 my-3 text-left">
            <div class="flex items-center justify-between pb-2 border-b border-blue-100">
                <span class="text-xs text-blue-900 font-bold">Seller Name</span>
                <span class="text-sm font-extrabold text-slate-900">${sc.full_name || 'Seller'}</span>
            </div>
            <div class="flex items-center justify-between py-2 border-b border-blue-100">
                <span class="text-xs text-blue-900 font-bold">Direct Phone</span>
                <span class="text-base font-black text-blue-900 tracking-wider font-mono">${sc.phone_number || 'N/A'}</span>
            </div>
            <div class="flex items-center justify-between pt-2">
                <span class="text-xs text-blue-900 font-bold">Location</span>
                <span class="text-xs font-semibold text-slate-700">${sc.city || ''} - ${sc.campus_or_area || ''}</span>
            </div>
        </div>

        <!-- Direct Contact Action Buttons -->
        <div class="grid grid-cols-2 gap-2.5 my-3">
            <a href="tel:${sc.phone_number || ''}" class="py-2.5 bg-blue-700 hover:bg-blue-800 text-white rounded-xl text-xs font-bold text-center flex items-center justify-center gap-1.5 shadow-sm transition-all">
                <i class="fa-solid fa-phone"></i> Call Seller
            </a>
            <a href="${waLink}" target="_blank" rel="noopener noreferrer" class="py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold text-center flex items-center justify-center gap-1.5 shadow-sm transition-all">
                <i class="fa-brands fa-whatsapp text-sm"></i> WhatsApp
            </a>
        </div>

        <button onclick="closeUnlockModal(); openYourCartModal(event);" class="w-full mt-3 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors">
            <i class="fa-solid fa-cart-shopping text-amber-500"></i> Done • View in 🛒 Your Cart
        </button>
    `;
}

// ==============================================
// 🛒 YOUR CART & UNLOCKED BOOKS MODAL WORKFLOW
// ==============================================
async function openYourCartModal(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (!STATE.currentUser) {
        openAuthModal('login');
        return;
    }
    const modal = document.getElementById('your-cart-modal');
    if (modal) modal.classList.remove('hidden');
    await loadYourCartData();
}
window.openYourCartModal = openYourCartModal;

function closeYourCartModal() {
    const modal = document.getElementById('your-cart-modal');
    if (modal) modal.classList.add('hidden');
}
window.closeYourCartModal = closeYourCartModal;

async function loadYourCartData() {
    const container = document.getElementById('your-cart-items-container');
    if (!container || !STATE.currentUser) return;

    container.innerHTML = `
        <div class="p-8 text-center text-slate-400">
            <i class="fa-solid fa-spinner fa-spin text-2xl text-blue-600"></i>
            <p class="text-xs mt-2">Loading your cart items...</p>
        </div>
    `;

    try {
        const res = await fetch(`/api/unlocks/user/${STATE.currentUser.id}/`, {
            headers: getAuthHeaders()
        });
        const data = await res.json();
        renderYourCartData(data);
    } catch (err) {
        console.error("Cart loading error:", err);
        container.innerHTML = `<p class="text-xs text-rose-500 text-center p-4">Error loading cart items.</p>`;
    }
}

function renderYourCartData(data) {
    const container = document.getElementById('your-cart-items-container');
    if (!container) return;

    const buyerUnlocks = data.as_buyer || [];

    if (buyerUnlocks.length === 0) {
        container.innerHTML = `
            <div class="p-8 text-center bg-slate-50/70 rounded-2xl border border-dashed border-slate-200">
                <div class="w-14 h-14 mx-auto mb-3 rounded-full bg-blue-50 text-blue-600 flex items-center justify-center text-xl">
                    <i class="fa-solid fa-cart-shopping"></i>
                </div>
                <h4 class="font-extrabold text-slate-800 text-sm">Your Cart is Empty</h4>
                <p class="text-xs text-slate-500 mt-1 max-w-xs mx-auto">
                    Browse books and unlock seller contacts to connect directly and finalize your book deals.
                </p>
                <button onclick="closeYourCartModal(); switchTab('home');" class="mt-4 px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white rounded-xl text-xs font-bold transition-all shadow-xs">
                    Browse Books
                </button>
            </div>
        `;
        return;
    }

    let html = '';
    buyerUnlocks.forEach(u => {
        const isCoupon = u.payment_method === 'coupon' || (u.transaction_id && String(u.transaction_id).startsWith('CPN'));
        const isWallet = u.payment_method === 'wallet' || (u.transaction_id && String(u.transaction_id).startsWith('WAL'));
        const isFreeTrial = (u.payment_method === 'free_trial' || parseFloat(u.fee_amount || 0) === 0) && !isCoupon;

        let paymentPill = `<span class="bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-black px-2 py-0.5 rounded-full">✅ PAID (TID Verified)</span>`;
        if (isCoupon) {
            paymentPill = `<span class="bg-purple-100 text-purple-800 border border-purple-300 text-[10px] font-black px-2 py-0.5 rounded-full">✅ PAID (Free Coupon)</span>`;
        } else if (isWallet) {
            paymentPill = `<span class="bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-black px-2 py-0.5 rounded-full">✅ PAID (Wallet)</span>`;
        } else if (isFreeTrial) {
            paymentPill = `<span class="bg-teal-100 text-teal-800 border border-teal-300 text-[10px] font-black px-2 py-0.5 rounded-full">✅ PAID (Free Trial)</span>`;
        }

        const isDealMade = u.deal_status === 'deal_made';
        const isRefunded = u.deal_status === 'no_deal_refunded';
        const isPending = !isDealMade && !isRefunded;

        const cleanPhone = (u.seller_phone || '').replace(/\D/g, '').replace(/^0+/, '');
        const waLink = `https://wa.me/92${cleanPhone}?text=Assalam-o-Alaikum%20${encodeURIComponent(u.seller_name || 'Seller')},%20I%20am%20contacting%20you%20regarding%20'${encodeURIComponent(u.listing_title || 'Book')}'%20on%20Bookzy%20AI.`;

        html += `
            <div class="p-3.5 bg-white rounded-2xl border border-slate-200/90 shadow-2xs hover:border-blue-200 transition-all">
                <div class="flex items-start justify-between gap-2 pb-2.5 border-b border-slate-100">
                    <div class="flex-1 min-w-0">
                        <h4 class="font-bold text-xs sm:text-sm text-slate-900 truncate">${u.listing_title}</h4>
                        <p class="text-[10px] text-slate-500 mt-0.5">Seller: <strong class="text-slate-800">${u.seller_name}</strong> • ${u.seller_city || 'Pakistan'}</p>
                    </div>
                    <div class="shrink-0 text-right">
                        ${paymentPill}
                    </div>
                </div>

                <!-- Seller Contact Numbers & Buttons -->
                <div class="bg-slate-50 border border-slate-200/80 rounded-xl p-2.5 my-2.5 flex items-center justify-between gap-2">
                    <div>
                        <span class="text-[10px] text-slate-500 font-semibold block">Seller Phone:</span>
                        <span class="font-mono font-bold text-xs text-blue-900">${u.seller_phone || 'Contact Unlocked'}</span>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                        ${u.seller_phone ? `
                            <a href="tel:${u.seller_phone}" class="px-2.5 py-1 bg-blue-700 hover:bg-blue-800 text-white rounded-lg text-xs font-bold flex items-center gap-1 transition-colors">
                                <i class="fa-solid fa-phone text-[10px]"></i> Call
                            </a>
                            <a href="${waLink}" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 transition-colors">
                                <i class="fa-brands fa-whatsapp text-xs"></i> WhatsApp
                            </a>
                        ` : ''}
                    </div>
                </div>

                <!-- Deal Status & Actions -->
                <div class="flex items-center justify-between pt-1 text-xs">
                    <div>
                        ${isDealMade ? `
                            <span class="text-emerald-700 font-extrabold text-[11px] flex items-center gap-1">
                                <i class="fa-solid fa-circle-check"></i> Deal Confirmed & Closed
                            </span>
                        ` : isRefunded ? `
                            <span class="text-blue-700 font-extrabold text-[11px] flex items-center gap-1">
                                <i class="fa-solid fa-rotate-left"></i> Deal Not Done (Rs. ${parseFloat(u.fee_amount || 50).toFixed(0)} Refunded)
                            </span>
                        ` : `
                            <span class="text-amber-700 font-bold text-[11px] flex items-center gap-1">
                                <i class="fa-solid fa-clock"></i> Deal in Progress
                            </span>
                        `}
                    </div>
                    ${isPending ? `
                        <div class="flex items-center gap-1.5">
                            <button onclick="confirmDealMade('${u.unlock_id}')" class="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold transition-colors">
                                Mark Deal Closed
                            </button>
                            <button onclick="openRefundModal('${u.unlock_id}')" class="px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-[11px] font-bold transition-colors">
                                Request Refund
                            </button>
                        </div>
                    ` : ''}
                </div>
            </div>
        `;
    });

    container.innerHTML = html;
}

// ==============================================
// REFUNDABLE WALLET TRANSACTION HISTORY MODAL
// ==============================================
async function openWalletHistoryModal(e) {
    if (e && e.preventDefault) e.preventDefault();
    if (!STATE.currentUser) {
        openAuthModal('login');
        return;
    }
    const modal = document.getElementById('wallet-history-modal');
    if (modal) modal.classList.remove('hidden');
    await loadWalletHistoryData();
}
window.openWalletHistoryModal = openWalletHistoryModal;

function closeWalletHistoryModal() {
    const modal = document.getElementById('wallet-history-modal');
    if (modal) modal.classList.add('hidden');
}
window.closeWalletHistoryModal = closeWalletHistoryModal;

async function loadWalletHistoryData() {
    const container = document.getElementById('wallet-ledger-items-container');
    const balDisplay = document.getElementById('wallet-modal-current-balance');
    if (!container || !STATE.currentUser) return;

    if (balDisplay) {
        balDisplay.textContent = `Rs. ${parseFloat(STATE.currentUser.wallet_balance ?? 0).toFixed(0)}`;
    }

    container.innerHTML = `
        <div class="p-6 text-center text-slate-400">
            <i class="fa-solid fa-spinner fa-spin text-xl text-amber-600"></i>
            <p class="text-xs mt-2">Loading wallet ledger...</p>
        </div>
    `;

    try {
        const res = await fetch(`/api/wallet/history/?user_id=${STATE.currentUser.id}`, {
            headers: getAuthHeaders()
        });
        const data = await res.json();
        if (balDisplay && data.current_balance) {
            balDisplay.textContent = `Rs. ${parseFloat(data.current_balance).toFixed(0)}`;
        }
        renderWalletHistoryData(data.ledger || []);
    } catch (err) {
        console.error("Wallet ledger loading error:", err);
        container.innerHTML = `<p class="text-xs text-rose-500 text-center p-4">Error loading ledger records.</p>`;
    }
}

function renderWalletHistoryData(ledger) {
    const container = document.getElementById('wallet-ledger-items-container');
    if (!container) return;

    if (!ledger || ledger.length === 0) {
        container.innerHTML = `<p class="text-xs text-slate-400 text-center p-4">No transactions recorded yet.</p>`;
        return;
    }

    let html = '';
    ledger.forEach(entry => {
        let amountColor = "text-emerald-700";
        let icon = "fa-arrow-down text-emerald-600";
        let badgeBg = "bg-emerald-50 text-emerald-800 border-emerald-200";

        if (entry.type === 'debit') {
            amountColor = "text-rose-700";
            icon = "fa-arrow-up text-rose-600";
            badgeBg = "bg-rose-50 text-rose-800 border-rose-200";
        } else if (entry.type === 'promo' || entry.type === 'trial') {
            amountColor = "text-purple-700";
            icon = "fa-gift text-purple-600";
            badgeBg = "bg-purple-50 text-purple-800 border-purple-200";
        }

        html += `
            <div class="p-3 bg-white rounded-xl border border-slate-200/90 shadow-2xs flex items-center justify-between gap-2.5">
                <div class="flex items-center gap-2.5 min-w-0 flex-1">
                    <div class="w-8 h-8 rounded-full ${badgeBg} border flex items-center justify-center shrink-0 text-xs">
                        <i class="fa-solid ${icon}"></i>
                    </div>
                    <div class="min-w-0 flex-1">
                        <div class="font-bold text-xs text-slate-900 truncate">${entry.title}</div>
                        <div class="text-[10px] text-slate-500 truncate">${entry.description}</div>
                        <div class="text-[9px] text-slate-400 font-mono mt-0.5">${entry.date || ''} • Ref: ${entry.ref || ''}</div>
                    </div>
                </div>
                <div class="text-right shrink-0">
                    <span class="font-black font-mono text-sm ${amountColor} block">Rs. ${entry.amount}</span>
                    <span class="text-[9px] font-bold px-1.5 py-0.2 rounded border ${badgeBg}">${entry.status}</span>
                </div>
            </div>
        `;
    });

    container.innerHTML = html;
}

// User Deals & Refund Workflow
async function loadUserDeals() {
    if (!STATE.currentUser) return;
    const container = document.getElementById('user-deals-container');
    if (!container) return;

    container.innerHTML = `
        <div class="p-8 text-center text-slate-400">
            <i class="fa-solid fa-spinner fa-spin text-2xl"></i>
            <p class="text-xs mt-2">Loading contact unlock records...</p>
        </div>
    `;

    try {
        const res = await fetch(`/api/unlocks/user/${STATE.currentUser.id}/`, {
            headers: getAuthHeaders()
        });
        const data = await res.json();
        renderDealsList(data);
    } catch (err) {
        container.innerHTML = `<p class="text-xs text-red-500 text-center p-4">Error loading records.</p>`;
    }
}

function renderDealsList(data) {
    const container = document.getElementById('user-deals-container');
    if (!container) return;

    const buyerUnlocks = data.as_buyer || [];
    const sellerUnlocks = data.as_seller || [];

    if (buyerUnlocks.length === 0 && sellerUnlocks.length === 0) {
        container.innerHTML = `
            <div class="p-8 text-center bg-white rounded-2xl border border-dashed border-slate-300">
                <i class="fa-solid fa-handshake text-3xl text-slate-300 mb-2"></i>
                <p class="text-sm font-semibold text-slate-700">No Contact Unlocks Yet</p>
                <p class="text-xs text-slate-500 mt-1">Unlocked seller contacts will appear here.</p>
                <button onclick="switchTab('home')" class="mt-3 px-4 py-2 bg-blue-700 text-white text-xs font-bold rounded-xl">Browse Books</button>
            </div>
        `;
        return;
    }

    let html = '';

    if (buyerUnlocks.length > 0) {
        html += `<h4 class="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Contacts You Unlocked (As Buyer)</h4>`;
        buyerUnlocks.forEach(u => {
            html += generateDealCard(u, 'buyer');
        });
    }

    if (sellerUnlocks.length > 0) {
        html += `<h4 class="text-xs font-bold text-slate-500 uppercase tracking-wider mt-4 mb-2">Buyers Contacting You (As Seller)</h4>`;
        sellerUnlocks.forEach(u => {
            html += generateDealCard(u, 'seller');
        });
    }

    container.innerHTML = html;
}

function generateDealCard(u, role) {
    const statusBadges = {
        'unlocked_pending': '<span class="bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-bold px-2 py-0.5 rounded-full"><i class="fa-solid fa-clock"></i> Pending Deal</span>',
        'deal_made': '<span class="bg-emerald-100 text-emerald-800 border border-emerald-300 text-[10px] font-bold px-2 py-0.5 rounded-full"><i class="fa-solid fa-circle-check"></i> Deal Confirmed</span>',
        'no_deal_refunded': '<span class="bg-blue-100 text-blue-800 border border-blue-300 text-[10px] font-bold px-2 py-0.5 rounded-full"><i class="fa-solid fa-rotate-left"></i> Rs. 50 Refunded</span>',
        'disputed': '<span class="bg-red-100 text-red-800 border border-red-300 text-[10px] font-bold px-2 py-0.5 rounded-full"><i class="fa-solid fa-triangle-exclamation"></i> Disputed</span>',
    };

    const isPending = u.deal_status === 'unlocked_pending';
    const otherPerson = role === 'buyer' ? u.seller_name : u.buyer_name;
    const otherPhone = role === 'buyer' ? u.seller_phone : u.buyer_phone;

    return `
        <div class="bg-white rounded-xl border border-slate-200 p-3.5 shadow-xs mb-3">
            <div class="flex items-center justify-between pb-2 border-b border-slate-100">
                <span class="text-xs font-extrabold text-slate-900 line-clamp-1">${u.listing_title}</span>
                ${statusBadges[u.deal_status] || ''}
            </div>

            <div class="grid grid-cols-2 gap-2 my-2.5 text-xs">
                <div>
                    <span class="text-[10px] text-slate-400 block">${role === 'buyer' ? 'Seller' : 'Buyer'} Name</span>
                    <span class="font-bold text-slate-800">${otherPerson}</span>
                </div>
                <div>
                    <span class="text-[10px] text-slate-400 block">Phone / WhatsApp</span>
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="font-mono font-bold text-blue-700">${otherPhone || 'N/A'}</span>
                        ${otherPhone ? `
                            <a href="https://wa.me/92${(otherPhone || '').replace(/\D/g, '').replace(/^0+/, '')}?text=Assalam-o-Alaikum%20${encodeURIComponent(otherPerson || '')},%20I%20am%20contacting%20you%20regarding%20'${encodeURIComponent(u.listing_title || 'Book')}'%20on%20Bookzy%20AI." target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600 hover:text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md transition-colors" title="Chat on WhatsApp">
                                <i class="fa-brands fa-whatsapp text-sm text-emerald-600"></i> WhatsApp
                            </a>
                        ` : ''}
                    </div>
                </div>
                <div>
                    <span class="text-[10px] text-slate-400 block">Book Listed Price</span>
                    <span class="font-extrabold text-slate-800">Rs. ${u.listing_price}</span>
                </div>
                <div>
                    <span class="text-[10px] text-slate-400 block">Unlock Fee Paid</span>
                    <span class="font-bold text-slate-800">Rs. ${u.fee_amount} (${u.payment_method})</span>
                </div>
            </div>

            ${u.refund_transaction_id ? `
                <div class="bg-blue-50 border border-blue-200 rounded-lg p-2 text-[11px] text-blue-900 mb-2">
                    <i class="fa-solid fa-rotate-left mr-1"></i> <strong>Refund Processed:</strong> Ref #${u.refund_transaction_id} • Credited to wallet.
                </div>
            ` : ''}

            <!-- Action buttons for deal -->
            ${isPending ? `
                <div class="pt-2 border-t border-slate-100 flex gap-2">
                    <button onclick="openReviewModal('${u.unlock_id}', '${u.seller_name}')" class="flex-1 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-sm flex items-center justify-center gap-1.5 transition-all active:scale-95 cursor-pointer" title="Deal Done & Rate Seller">
                        <i class="fa-solid fa-circle-check"></i>
                        <span>✅ Deal Done (Rate Seller)</span>
                    </button>
                    <button onclick="cancelDealRefundPrompt('${u.unlock_id}')" class="flex-1 py-2 bg-white hover:bg-rose-50 text-slate-700 hover:text-rose-700 rounded-xl text-xs font-bold border border-slate-300 hover:border-rose-300 flex items-center justify-center gap-1.5 transition-all active:scale-95 cursor-pointer" title="No Deal (Claim Refund)">
                        <i class="fa-solid fa-circle-xmark"></i>
                        <span>❌ No Deal (Claim Refund)</span>
                    </button>
                </div>
            ` : ''}

            ${u.deal_status === 'deal_made' && role === 'buyer' && !u.has_review ? `
                <div class="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                    <span class="text-xs font-bold text-emerald-700 flex items-center gap-1">
                        <i class="fa-solid fa-check-double"></i> Deal Completed
                    </span>
                    <button onclick="openReviewModal('${u.unlock_id}', '${u.seller_name}')" class="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer">
                        <i class="fa-solid fa-star text-amber-300"></i>
                        <span>Rate Seller</span>
                    </button>
                </div>
            ` : ''}

            ${u.deal_status === 'deal_made' && u.has_review ? `
                <div class="pt-2 border-t border-slate-100 text-[11px] font-bold text-amber-600 flex items-center gap-1">
                    <i class="fa-solid fa-star"></i> Deal Closed & Rated
                </div>
            ` : ''}
        </div>
    `;
}

// Global Lightweight Toast Notification
function showToast(message, type = 'success') {
    let container = document.getElementById('bookzy-toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'bookzy-toast-container';
        container.className = 'fixed bottom-5 right-5 z-[200] flex flex-col gap-2 max-w-sm pointer-events-none';
        document.body.appendChild(container);
    }
    const toast = document.createElement('div');
    const isSuccess = type === 'success';
    const bgClass = isSuccess ? 'bg-emerald-600 text-white' : (type === 'error' ? 'bg-red-600 text-white' : 'bg-slate-900 text-white');
    const iconClass = isSuccess ? 'fa-solid fa-circle-check' : (type === 'error' ? 'fa-solid fa-circle-exclamation' : 'fa-solid fa-bell');
    toast.className = `${bgClass} px-4 py-3 rounded-2xl shadow-xl flex items-center gap-3 text-xs font-bold pointer-events-auto transition-all duration-300 transform translate-y-4 opacity-0`;
    toast.innerHTML = `
        <i class="${iconClass} text-base shrink-0"></i>
        <span class="flex-1 leading-snug">${message}</span>
        <button onclick="this.parentElement.remove()" class="text-white/80 hover:text-white ml-2 text-sm leading-none cursor-pointer">×</button>
    `;
    container.appendChild(toast);
    requestAnimationFrame(() => {
        toast.classList.remove('translate-y-4', 'opacity-0');
    });
    setTimeout(() => {
        toast.classList.add('opacity-0', 'translate-y-2');
        setTimeout(() => toast.remove(), 350);
    }, 4500);
}
window.showToast = showToast;

// Confirm Deal Made
async function confirmDeal(unlockId) {
    if (!confirm("Are you sure the book deal was completed? Bookzy AI will finalize the Rs. 50 fee and mark the book as sold.")) {
        return;
    }

    try {
        const res = await fetch(`/api/unlocks/${unlockId}/confirm_deal/`, {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ user_id: STATE.currentUser.id })
        });
        const data = await res.json();
        showToast(data.message || "Deal completed successfully!");
        loadUserDeals();
        loadInitialData();
    } catch (err) {
        alert("Error confirming deal.");
    }
}

// Cancel Deal & Trigger Instant Refund
async function cancelDealRefundPrompt(unlockId) {
    const reason = prompt("Reason for no deal (e.g. Seller unresponsive, Book already sold elsewhere):", "Seller had already sold the book.");
    if (reason === null) return;

    try {
        const res = await fetch(`/api/unlocks/${unlockId}/cancel_deal/`, {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ reason: reason })
        });
        const data = await res.json();
        showToast(data.message || "Deal cancelled. Refund processed to your wallet.");
        loadUserDeals();
        const meRes = await fetch('/api/auth/me/', { headers: getAuthHeaders() });
        if (meRes.ok) {
            STATE.currentUser = await meRes.json();
            savePersistentAuth(STATE.currentUser, getStoredAuthToken());
        }
        updateUserUI();
    } catch (err) {
        alert("Error processing refund.");
    }
}

// Seller Dashboard: "My Published Listings"
async function loadMySellerListings() {
    if (!STATE.currentUser) return;
    const container = document.getElementById('seller-my-listings-container');
    if (!container) return;

    try {
        const res = await fetch(`/api/listings/seller/${STATE.currentUser.id}/`, {
            headers: getAuthHeaders()
        });
        const listings = await res.json();

        if (listings.length === 0) {
            container.innerHTML = `
                <div class="p-4 text-center text-slate-400 text-xs">
                    You have not published any book listings yet. Click <strong>Sell</strong> to list a book!
                </div>
            `;
            return;
        }

        container.innerHTML = listings.map(l => {
            const isSold = l.status === 'sold';
            return `
            <div class="p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between text-xs">
                <div class="flex items-center gap-2.5">
                    <div class="relative">
                        <img src="${l.display_image || l.photo_url || l.book.cover_image || 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=100'}" class="w-10 h-14 object-cover rounded-md shadow-xs">
                        ${isSold ? `<span class="absolute inset-0 bg-slate-900/60 rounded-md flex items-center justify-center text-[9px] font-black text-amber-400 tracking-wider">SOLD</span>` : ''}
                    </div>
                    <div>
                        <h5 class="font-bold text-slate-900 line-clamp-1">${l.book.title}</h5>
                        <p class="text-[11px] text-slate-500">Rs. ${l.price} • ${l.condition}</p>
                        <span class="inline-block mt-0.5 px-1.5 py-0.2 rounded text-[10px] font-bold ${!isSold ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'}">
                            ${!isSold ? 'Active' : 'SOLD'}
                        </span>
                    </div>
                </div>

                <div class="flex items-center gap-1.5">
                    ${!isSold ? `
                        <button onclick="markListingAsSoldAction(${l.id})" class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold shadow-xs flex items-center gap-1 transition-all active:scale-95 cursor-pointer" title="Mark as Sold">
                            <i class="fa-solid fa-check"></i>
                            <span>✓ Mark as Sold</span>
                        </button>
                    ` : `
                        <button onclick="toggleListingStatusAction(${l.id})" class="px-2 py-1 bg-white border border-slate-300 hover:bg-slate-100 rounded text-[11px] font-semibold text-slate-700" title="Reactivate listing">
                            Reactivate
                        </button>
                    `}
                    <button onclick="openEditListingModal(${l.id})" class="px-2.5 py-1 bg-blue-700 hover:bg-blue-800 text-white rounded-lg text-[11px] font-bold" title="Edit Price/Condition">
                        Edit
                    </button>
                    <button onclick="deleteListingAction(${l.id})" class="p-1 text-red-500 hover:text-red-700" title="Delete">
                        <i class="fa-solid fa-trash text-xs"></i>
                    </button>
                </div>
            </div>
            `;
        }).join('');
    } catch (e) {
        console.error(e);
    }
}

// Mark Listing as Sold (Seller Side Instant Closure)
async function markListingAsSoldAction(listingId) {
    if (!confirm("Are you sure you want to mark this book as SOLD? This will close active deals and display a SOLD badge.")) {
        return;
    }

    try {
        const res = await fetch(`/api/listings/${listingId}/mark-sold/`, {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' })
        });
        const data = await res.json();
        if (res.ok) {
            showToast(data.message || "Book marked as SOLD! Deal marked as completed.");
            if (typeof loadMySellerListings === 'function') loadMySellerListings();
            if (typeof loadUserDeals === 'function') loadUserDeals();
            if (typeof loadInitialData === 'function') loadInitialData();
            if (typeof applyFilters === 'function') applyFilters();
        } else {
            alert(data.error || "Failed to mark listing as sold.");
        }
    } catch (err) {
        console.error(err);
        alert("An error occurred while marking the listing as sold.");
    }
}
window.markListingAsSoldAction = markListingAsSoldAction;

async function toggleListingStatusAction(listingId) {
    try {
        const res = await fetch(`/api/listings/${listingId}/toggle_status/`, { 
            method: 'POST',
            headers: getAuthHeaders()
        });
        const data = await res.json();
        alert(data.message);
        loadMySellerListings();
        applyFilters();
    } catch (e) {
        alert("Error toggling status");
    }
}

async function deleteListingAction(listingId) {
    if (!confirm("Are you sure you want to delete this book listing?")) return;
    try {
        const res = await fetch(`/api/listings/${listingId}/delete/`, {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ seller_id: STATE.currentUser.id })
        });
        const data = await res.json();
        alert(data.message);
        loadMySellerListings();
        applyFilters();
    } catch (e) {
        alert("Error deleting listing");
    }
}

// Edit Listing Modal
async function openEditListingModal(listingId) {
    if (typeof checkSellerPendingDeals === 'function') {
        const isLocked = await checkSellerPendingDeals();
        if (isLocked) return;
    }
    const listing = STATE.listings.find(l => l.id === listingId);
    if (!listing) return;

    document.getElementById('edit-listing-id').value = listing.id;
    document.getElementById('edit-modal-title').textContent = listing.book.title;
    document.getElementById('edit-price-input').value = listing.price;
    document.getElementById('edit-condition-select').value = listing.condition;
    document.getElementById('edit-pickup-input').value = listing.pickup_location;
    document.getElementById('edit-desc-input').value = listing.description || '';
    document.getElementById('edit-status-select').value = listing.status;

    document.getElementById('edit-listing-modal').classList.remove('hidden');
}

function closeEditListingModal() {
    document.getElementById('edit-listing-modal').classList.add('hidden');
}
window.closeEditListingModal = closeEditListingModal;

async function submitEditListing() {
    const id = document.getElementById('edit-listing-id').value;
    const price = document.getElementById('edit-price-input').value;
    const cond = document.getElementById('edit-condition-select').value;
    const pickup = document.getElementById('edit-pickup-input').value;
    const desc = document.getElementById('edit-desc-input').value;
    const status = document.getElementById('edit-status-select').value;

    try {
        const res = await fetch(`/api/listings/${id}/edit/`, {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
                seller_id: STATE.currentUser.id,
                price: price,
                condition: cond,
                pickup_location: pickup,
                description: desc,
                status: status
            })
        });
        const data = await res.json();
        if (res.status === 423 || data.locked) {
            closeEditListingModal();
            if (data.pending_deals && data.pending_deals.length > 0 && typeof displayMandatoryDealLockModal === 'function') {
                displayMandatoryDealLockModal(data.pending_deals);
            } else if (typeof checkSellerPendingDeals === 'function') {
                await checkSellerPendingDeals();
            }
            alert(data.error || "Action Required: You have pending deals that require confirmation.");
            return;
        }
        alert(data.message);
        closeEditListingModal();
        loadMySellerListings();
        applyFilters();
    } catch (e) {
        alert("Error saving edits");
    }
}

// Real Auth Modal (Login & Register)
function openAuthModal(mode = 'login', bannerText = '') {
    switchAuthTab(mode);
    const banner = document.getElementById('auth-modal-banner');
    const bannerTextEl = document.getElementById('auth-modal-banner-text');
    if (banner && bannerTextEl) {
        if (bannerText) {
            bannerTextEl.textContent = bannerText;
            banner.classList.remove('hidden');
        } else {
            banner.classList.add('hidden');
        }
    }
    document.getElementById('auth-modal').classList.remove('hidden');
}

function switchToSignInFromRegister(phonePrefill) {
    switchAuthTab('login');
    const loginIdent = document.getElementById('login-identifier');
    const loginPass = document.getElementById('login-password');
    if (loginIdent && phonePrefill) {
        loginIdent.value = phonePrefill;
    }
    if (loginPass) {
        loginPass.focus();
    }
}
window.switchToSignInFromRegister = switchToSignInFromRegister;

function showAuthError(msg, options = {}) {
    const banner = document.getElementById('auth-error-banner');
    const bannerText = document.getElementById('auth-error-banner-text');
    if (banner && bannerText) {
        bannerText.textContent = msg || "An error occurred. Please check your details.";
        if (options && options.signInPhone !== undefined) {
            const link = document.createElement('button');
            link.type = 'button';
            link.textContent = 'Sign In Instead →';
            link.className = 'ml-1.5 inline-flex items-center font-extrabold text-blue-700 hover:text-blue-900 underline underline-offset-2 cursor-pointer';
            link.addEventListener('click', () => switchToSignInFromRegister(options.signInPhone));
            bannerText.appendChild(document.createTextNode(' '));
            bannerText.appendChild(link);
        }
        banner.classList.remove('hidden');
        banner.classList.add('flex');
    } else {
        alert(msg);
    }
}

function clearAuthError() {
    const banner = document.getElementById('auth-error-banner');
    if (banner) {
        banner.classList.add('hidden');
        banner.classList.remove('flex');
    }
}

function closeAuthModal() {
    clearAuthError();
    const banner = document.getElementById('auth-modal-banner');
    if (banner) banner.classList.add('hidden');
    window.openSellAfterAuth = false;
    window.pendingSellIsbn = null;
    document.getElementById('auth-modal').classList.add('hidden');
}
window.closeAuthModal = closeAuthModal;

function switchAuthTab(mode) {
    clearAuthError();
    const loginForm = document.getElementById('auth-login-form');
    const regForm = document.getElementById('auth-register-form');
    const loginTab = document.getElementById('auth-tab-login');
    const regTab = document.getElementById('auth-tab-register');

    if (mode === 'login') {
        loginForm.classList.remove('hidden');
        regForm.classList.add('hidden');
        loginTab.classList.add('text-blue-700', 'border-b-2', 'border-blue-700');
        loginTab.classList.remove('text-slate-400');
        regTab.classList.remove('text-blue-700', 'border-b-2', 'border-blue-700');
        regTab.classList.add('text-slate-400');
    } else {
        loginForm.classList.add('hidden');
        regForm.classList.remove('hidden');
        regTab.classList.add('text-blue-700', 'border-b-2', 'border-blue-700');
        regTab.classList.remove('text-slate-400');
        loginTab.classList.remove('text-blue-700', 'border-b-2', 'border-blue-700');
        loginTab.classList.add('text-slate-400');
    }
}

async function handleAuthLogin(e) {
    e.preventDefault();
    clearAuthError();
    const identInput = document.getElementById('login-identifier');
    let ident = identInput ? identInput.value.trim() : '';
    const passInput = document.getElementById('login-password');
    const pass = passInput ? passInput.value : '';

    if (!ident || !pass) {
        showAuthError("Please enter both username/phone and password.");
        return;
    }

    // Normalize Pakistani phone formats if input looks like a phone number (not email/username)
    let cleanIdent = ident;
    const normalizedPhone = normalizePkPhone(ident);
    if (normalizedPhone && normalizedPhone.length === 11 && normalizedPhone.startsWith('03')) {
        cleanIdent = normalizedPhone;
    }

    const loginBtn = e.target.querySelector('button[type="submit"]');
    const origBtnHtml = loginBtn ? loginBtn.innerHTML : '';
    if (loginBtn) {
        loginBtn.disabled = true;
        loginBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> Signing In...';
    }

    try {
        const csrfToken = getCookie('csrftoken');
        const headers = { 'Content-Type': 'application/json' };
        if (csrfToken) headers['X-CSRFToken'] = csrfToken;

        const recoveryHints = getRecoveryHintsForIdentifier(cleanIdent || ident);

        const res = await fetch('/api/auth/login/', {
            method: 'POST',
            credentials: 'same-origin',
            headers: headers,
            body: JSON.stringify({
                phone_or_username: cleanIdent,
                raw_identifier: ident,
                password: pass,
                full_name: recoveryHints.full_name || '',
                city: recoveryHints.city || '',
                recovery_hint: Boolean(recoveryHints.full_name || recoveryHints.city)
            })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
            const token = data.token || (data.profile && data.profile.token);
            const userId = data.id || (data.profile && data.profile.id);
            const userObj = data.profile || {
                id: userId,
                full_name: data.full_name || recoveryHints.full_name || ident,
                phone_number: data.phone || '',
                city: data.city || recoveryHints.city || 'Islamabad',
                wallet_balance: data.wallet_balance || '0.00'
            };
            savePersistentAuth(userObj, token);
            STATE.currentUser = userObj;
            if (!STATE.allUsers.some(u => u.id == userObj.id)) {
                STATE.allUsers.unshift(userObj);
            }
            if (data.is_staff) {
                localStorage.setItem('bookbazaar_admin_token', token);
            }
            updateUserUI();

            if (window.openSellAfterAuth) {
                sessionStorage.setItem('bookzy_open_sell_after_reload', 'true');
                if (window.pendingSellIsbn) {
                    sessionStorage.setItem('bookzy_pending_sell_isbn', window.pendingSellIsbn);
                }
                if (window.pendingSellMode) {
                    sessionStorage.setItem('bookzy_pending_sell_mode', window.pendingSellMode);
                }
            }
            closeAuthModal();
            location.reload();
        } else {
            // STRICT PRESERVATION & BUG FIX:
            // NEVER automatically switch to register tab on failed login!
            // Show clear, specific inline red error message inside modal
            const errorMsg = data.error || data.detail || (res.status === 404 ? "No account found with this mobile number or username. Please check your credentials or click 'Create Account' to register." : "Incorrect credentials. Please try again.");
            showAuthError(errorMsg);
        }
    } catch (err) {
        console.error("Login error:", err);
        showAuthError(err.message || "Network error during login. Please try again.");
    } finally {
        if (loginBtn) {
            loginBtn.disabled = false;
            loginBtn.innerHTML = origBtnHtml;
        }
    }
}

async function handleAuthRegister(e) {
    e.preventDefault();
    clearAuthError();
    const fullname = document.getElementById('reg-fullname')?.value.trim() || '';
    const phoneRaw = document.getElementById('reg-phone')?.value.trim() || '';
    const city = document.getElementById('reg-city')?.value || 'Islamabad';
    const password = document.getElementById('reg-password')?.value || '';

    if (!fullname || !phoneRaw || !password) {
        showAuthError("Please fill in all required fields (Full Name, Mobile Number, Password).");
        return;
    }

    // Normalize Pakistani phone input via single helper
    const cleanPhone = normalizePkPhone(phoneRaw);

    if (cleanPhone.length !== 11 || !cleanPhone.startsWith('03')) {
        showAuthError("Please enter a valid 11-digit Pakistani phone number (e.g. 03001234567).");
        return;
    }

    if (password.length < 4) {
        showAuthError("Password must be at least 4 characters long.");
        return;
    }

    const regBtn = e.target.querySelector('button[type="submit"]');
    const origBtnHtml = regBtn ? regBtn.innerHTML : '';
    if (regBtn) {
        regBtn.disabled = true;
        regBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> Registering Account...';
    }

    try {
        const csrfToken = getCookie('csrftoken');
        const headers = { 'Content-Type': 'application/json' };
        if (csrfToken) headers['X-CSRFToken'] = csrfToken;

        const res = await fetch('/api/auth/register/', {
            method: 'POST',
            credentials: 'same-origin',
            headers: headers,
            body: JSON.stringify({
                full_name: fullname,
                phone_number: cleanPhone,
                city: city,
                password: password
            })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
            const token = data.token || (data.profile && data.profile.token);
            const userId = data.id || (data.profile && data.profile.id);
            const userObj = data.profile || {
                id: userId,
                full_name: data.full_name || fullname,
                phone_number: data.phone || cleanPhone,
                city: data.city || city,
                wallet_balance: data.wallet_balance ?? '0.00'
            };
            savePersistentAuth(userObj, token);
            STATE.currentUser = userObj;
            if (!STATE.allUsers.some(u => u.id == userObj.id)) {
                STATE.allUsers.unshift(userObj);
            }
            updateUserUI();

            if (window.openSellAfterAuth) {
                sessionStorage.setItem('bookzy_open_sell_after_reload', 'true');
                if (window.pendingSellIsbn) {
                    sessionStorage.setItem('bookzy_pending_sell_isbn', window.pendingSellIsbn);
                }
                if (window.pendingSellMode) {
                    sessionStorage.setItem('bookzy_pending_sell_mode', window.pendingSellMode);
                }
            }
            closeAuthModal();
            location.reload();
        } else {
            if (regBtn) {
                regBtn.disabled = false;
                regBtn.innerHTML = origBtnHtml;
            }
            const errorMsg = data.error || data.detail || (typeof data === 'string' ? data : "Registration failed. Please check your details.");
            const isDupPhone = Boolean(data.already_registered) || errorMsg.toLowerCase().includes('already registered');
            if (isDupPhone) {
                switchToSignInFromRegister(data.normalized_phone || cleanPhone);
                showAuthError(data.error || "This phone number is already registered. Please sign in below.");
            } else {
                showAuthError(errorMsg);
            }
        }
    } catch (err) {
        if (regBtn) {
            regBtn.disabled = false;
            regBtn.innerHTML = origBtnHtml;
        }
        console.error("Registration error:", err);
        showAuthError(err.message || "Registration error. Please check your connection and try again.");
    }
}

// Seller Review Modal & 5-Star Rating System
function setRatingValue(val) {
    const input = document.getElementById('review-rating-select');
    if (input) input.value = val;

    const labels = {
        1: "★☆☆☆☆ (1.0 - Poor)",
        2: "★★☆☆☆ (2.0 - Below Average)",
        3: "★★★☆☆ (3.0 - Average)",
        4: "★★★★☆ (4.0 - Good)",
        5: "★★★★★ (5.0 - Excellent)"
    };
    const labelEl = document.getElementById('star-rating-label');
    if (labelEl) {
        labelEl.textContent = labels[val] || `${val}.0 Stars`;
    }

    const starBtns = document.querySelectorAll('#clickable-stars-container .star-btn');
    starBtns.forEach(btn => {
        const rating = parseInt(btn.getAttribute('data-rating') || '0', 10);
        if (rating <= val) {
            btn.classList.remove('text-slate-300');
            btn.classList.add('text-amber-400');
        } else {
            btn.classList.remove('text-amber-400');
            btn.classList.add('text-slate-300');
        }
    });
}
window.setRatingValue = setRatingValue;

function openReviewModal(unlockId, sellerName, listingId = null, sellerId = null) {
    const modal = document.getElementById('review-modal');
    if (!modal) return;
    const unlockInput = document.getElementById('review-unlock-id');
    if (unlockInput) unlockInput.value = unlockId || '';
    const listingInput = document.getElementById('review-listing-id');
    if (listingInput) listingInput.value = listingId || '';
    const sellerInput = document.getElementById('review-seller-id');
    if (sellerInput) sellerInput.value = sellerId || '';
    const sellerEl = document.getElementById('review-seller-name');
    if (sellerEl) sellerEl.textContent = sellerName || 'Seller';
    const commentEl = document.getElementById('review-comment-input');
    if (commentEl) commentEl.value = '';
    setRatingValue(5);
    modal.classList.remove('hidden');
}
window.openReviewModal = openReviewModal;

function closeReviewModal() {
    const modal = document.getElementById('review-modal');
    if (modal) modal.classList.add('hidden');
}
window.closeReviewModal = closeReviewModal;

async function submitReview() {
    const unlockId = document.getElementById('review-unlock-id')?.value;
    const listingId = document.getElementById('review-listing-id')?.value;
    const sellerId = document.getElementById('review-seller-id')?.value;
    const rating = document.getElementById('review-rating-select')?.value || 5;
    const comment = document.getElementById('review-comment-input')?.value || '';

    if (!unlockId && !listingId && !sellerId) {
        alert("Review target reference is missing.");
        return;
    }

    const submitBtn = document.getElementById('review-submit-btn');
    if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Submitting...`;
    }

    try {
        const payload = { rating: rating, comment: comment };
        if (unlockId) payload.unlock_id = unlockId;
        if (listingId) payload.listing_id = listingId;
        if (sellerId) payload.seller_id = sellerId;

        const res = await fetch('/api/reviews/create/', {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (res.ok) {
            closeReviewModal();
            showToast("Deal closed! Thank you for rating the seller.");
            if (typeof loadUserDeals === 'function') loadUserDeals();
            if (typeof loadInitialData === 'function') loadInitialData();
            if (typeof loadMySellerListings === 'function') loadMySellerListings();
            if (typeof loadMyAccountData === 'function') loadMyAccountData();
        } else {
            alert(data.error || "Error submitting review.");
        }
    } catch (err) {
        console.error(err);
        alert("Error submitting review.");
    } finally {
        if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.innerHTML = `<i class="fa-solid fa-check"></i> <span>Submit Rating & Close Deal</span>`;
        }
    }
}
window.submitReview = submitReview;

// Helper: safe HTML escaping for client-side rendering
function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}
window.escapeHtml = escapeHtml;

// =========================================================================
// MY ACCOUNT & SELLER DASHBOARD CONTROLLER
// =========================================================================
let MY_ACCOUNT_CACHE = {
    profile: null,
    summary: null,
    listings: [],
    unlocks_received: [],
    deal_history: [],
    reviews: []
};

async function openMyAccountModal() {
    if (!STATE.currentUser) {
        openAuthModal('login');
        return;
    }
    if (typeof checkSellerPendingDeals === 'function') {
        const isLocked = await checkSellerPendingDeals();
        if (isLocked) return;
    }
    const modal = document.getElementById('my-account-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    switchAccountTab('listings');
    await loadMyAccountData();
}
window.openMyAccountModal = openMyAccountModal;

function closeMyAccountModal() {
    const modal = document.getElementById('my-account-modal');
    if (modal) modal.classList.add('hidden');
}
window.closeMyAccountModal = closeMyAccountModal;

function switchAccountTab(tabKey) {
    const tabs = ['listings', 'unlocks', 'history', 'reviews'];
    tabs.forEach(t => {
        const btn = document.getElementById(`account-tab-${t}`);
        const panel = document.getElementById(`account-panel-${t}`);
        if (t === tabKey) {
            if (btn) {
                btn.classList.add('text-blue-700', 'border-b-2', 'border-blue-700');
                btn.classList.remove('text-slate-500', 'border-transparent');
            }
            if (panel) panel.classList.remove('hidden');
        } else {
            if (btn) {
                btn.classList.remove('text-blue-700', 'border-b-2', 'border-blue-700');
                btn.classList.add('text-slate-500', 'border-transparent');
            }
            if (panel) panel.classList.add('hidden');
        }
    });
}
window.switchAccountTab = switchAccountTab;

async function loadMyAccountData() {
    try {
        const res = await fetch('/api/seller/dashboard/', {
            headers: getAuthHeaders()
        });
        if (res.status === 423) {
            const lockedData = await res.json().catch(() => ({}));
            closeMyAccountModal();
            if (lockedData.pending_deals && lockedData.pending_deals.length > 0 && typeof displayMandatoryDealLockModal === 'function') {
                displayMandatoryDealLockModal(lockedData.pending_deals);
            } else if (typeof checkSellerPendingDeals === 'function') {
                await checkSellerPendingDeals();
            }
            return;
        }
        if (!res.ok) {
            console.warn("Failed to fetch seller dashboard data:", res.status);
            return;
        }
        const data = await res.json();
        MY_ACCOUNT_CACHE = data;
        renderMyAccountUI(data);
    } catch (err) {
        console.error("Error loading My Account data:", err);
    }
}
window.loadMyAccountData = loadMyAccountData;

function renderMyAccountUI(data) {
    const prof = data.profile || {};
    const sum = data.summary || {};

    // Header Profile
    const nameEl = document.getElementById('account-profile-name');
    const phoneEl = document.getElementById('account-profile-phone');
    const cityEl = document.getElementById('account-profile-city');
    const scoreEl = document.getElementById('account-rating-score');
    const reviewsEl = document.getElementById('account-reviews-count');

    if (nameEl) nameEl.textContent = prof.full_name || 'Seller';
    if (phoneEl) phoneEl.innerHTML = `<i class="fa-solid fa-phone text-[10px]"></i> ${prof.phone_number || ''}`;
    if (cityEl) cityEl.innerHTML = `<i class="fa-solid fa-location-dot text-[10px]"></i> ${prof.city || 'Islamabad'}${prof.campus_or_area ? ' (' + prof.campus_or_area + ')' : ''}`;
    if (scoreEl) scoreEl.textContent = (prof.rating || 5.0).toFixed(1);
    if (reviewsEl) reviewsEl.textContent = `(${prof.total_reviews || 0} reviews)`;

    // 4 Quick Stats
    const statListings = document.getElementById('account-stat-listings');
    const statUnlocks = document.getElementById('account-stat-unlocks');
    const statDeals = document.getElementById('account-stat-deals');
    const statWallet = document.getElementById('account-stat-wallet');

    if (statListings) statListings.textContent = `${sum.active_listings || 0} Active / ${sum.total_listings || 0} Total`;
    if (statUnlocks) statUnlocks.textContent = `${sum.unlocks_received || 0} Buyers Unlocked`;
    if (statDeals) statDeals.textContent = `${sum.deals_done || 0} Done / ${sum.deals_pending || 0} Pending`;
    if (statWallet) statWallet.textContent = `Rs. ${(prof.wallet_balance || 0).toFixed(0)}`;

    // Badges on tabs
    const badgeListings = document.getElementById('account-badge-listings');
    const badgeUnlocks = document.getElementById('account-badge-unlocks');
    const badgeReviews = document.getElementById('account-badge-reviews');

    if (badgeListings) badgeListings.textContent = (data.listings || []).length;
    if (badgeUnlocks) badgeUnlocks.textContent = (data.unlocks_received || []).length;
    if (badgeReviews) badgeReviews.textContent = (data.reviews || []).length;

    // Render Panels
    renderAccountListings(data.listings || []);
    renderAccountUnlocks(data.unlocks_received || []);
    renderAccountHistory(data.deal_history || []);
    renderAccountReviews(data.reviews || [], prof);
}

function renderAccountListings(listings) {
    const container = document.getElementById('account-listings-container');
    const empty = document.getElementById('account-listings-empty');
    if (!container) return;

    if (!listings.length) {
        container.innerHTML = '';
        if (empty) empty.classList.remove('hidden');
        return;
    }
    if (empty) empty.classList.add('hidden');

    container.innerHTML = listings.map(l => {
        const isSold = l.status === 'sold';
        const statusBadge = isSold 
            ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-slate-200 text-slate-700">SOLD</span>`
            : `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800">ACTIVE</span>`;
        const priceDisplay = l.is_free ? 'Free / Donation' : `Rs. ${parseInt(l.price)}`;

        const soldBtn = !isSold 
            ? `<button onclick="markListingSoldFromAccount(${l.id})" class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-1 shadow-2xs">
                    <i class="fa-solid fa-check"></i> <span>Mark Sold</span>
               </button>`
            : `<button onclick="relistListingFromAccount(${l.id})" class="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-1 shadow-2xs">
                    <i class="fa-solid fa-rotate-left"></i> <span>Relist</span>
               </button>`;

        return `
            <div class="bg-white rounded-2xl p-3 border border-slate-200/80 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:border-blue-300 transition-all">
                <div class="flex items-center gap-3 min-w-0">
                    <img src="${l.cover_image || 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=120'}" 
                         alt="${escapeHtml(l.title)}" 
                         class="w-12 h-16 object-cover rounded-xl border border-slate-200 shrink-0 bg-slate-100">
                    <div class="min-w-0">
                        <div class="flex items-center gap-2">
                            <h4 class="font-bold text-xs text-slate-900 truncate">${escapeHtml(l.title)}</h4>
                            ${statusBadge}
                        </div>
                        <div class="text-[11px] text-slate-500 truncate">${escapeHtml(l.author)} • ${l.condition || 'Good'} • ${l.city || ''}</div>
                        <div class="flex items-center gap-3 text-xs mt-1">
                            <span class="font-extrabold text-blue-700">${priceDisplay}</span>
                            <span class="text-[11px] text-slate-500 font-medium">
                                <i class="fa-solid fa-unlock-keyhole text-blue-500 text-[10px]"></i> ${l.unlocks_count || 0} unlocks
                            </span>
                            <span class="text-[10px] text-slate-400 font-mono">${l.created_at || ''}</span>
                        </div>
                    </div>
                </div>
                <div class="flex items-center gap-2 shrink-0 self-end sm:self-center">
                    ${soldBtn}
                    <button onclick="deleteListingFromAccount(${l.id})" class="px-2 py-1 text-rose-600 hover:bg-rose-50 rounded-lg text-xs font-bold transition-all" title="Delete listing">
                        <i class="fa-solid fa-trash-can"></i>
                    </button>
                </div>
            </div>
        `;
    }).join('');
}

function renderAccountUnlocks(unlocks) {
    const container = document.getElementById('account-unlocks-container');
    const empty = document.getElementById('account-unlocks-empty');
    if (!container) return;

    if (!unlocks.length) {
        container.innerHTML = '';
        if (empty) empty.classList.remove('hidden');
        return;
    }
    if (empty) empty.classList.add('hidden');

    container.innerHTML = unlocks.map(u => {
        let statusBadge = '';
        if (u.deal_status === 'deal_made') {
            statusBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800">DEAL DONE</span>`;
        } else if (u.deal_status === 'disputed') {
            statusBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-100 text-rose-800">DISPUTED / REFUND REQ</span>`;
        } else if (u.deal_status === 'no_deal_refunded') {
            statusBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-slate-200 text-slate-700">REFUNDED</span>`;
        } else {
            statusBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-800">PENDING DEAL</span>`;
        }

        const markDoneBtn = u.can_mark_done
            ? `<button onclick="markDealDoneFromAccount('${u.unlock_id}', '${escapeHtml(u.buyer_name)}')" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all shadow-2xs flex items-center gap-1.5 shrink-0">
                    <i class="fa-solid fa-check"></i> <span>Mark Deal Done</span>
               </button>`
            : '';

        const cleanPhone = (u.buyer_phone || '').replace(/[^0-9]/g, '');
        const waLink = cleanPhone ? `https://wa.me/92${cleanPhone.replace(/^0+/, '')}` : '#';

        return `
            <div class="bg-white rounded-2xl p-3.5 border border-slate-200/80 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div class="min-w-0">
                    <div class="flex items-center gap-2">
                        <span class="font-extrabold text-xs text-slate-900">${escapeHtml(u.buyer_name)}</span>
                        ${statusBadge}
                    </div>
                    <div class="text-xs text-slate-600 mt-0.5">
                        Requested: <strong class="text-slate-800">${escapeHtml(u.book_title)}</strong>
                    </div>
                    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 mt-1">
                        <span class="font-mono text-slate-700"><i class="fa-solid fa-phone text-[9px] text-slate-400"></i> ${u.buyer_phone}</span>
                        ${u.buyer_city ? `<span><i class="fa-solid fa-location-dot text-[9px] text-slate-400"></i> ${escapeHtml(u.buyer_city)}</span>` : ''}
                        <span class="text-slate-400">${u.unlocked_at}</span>
                    </div>
                </div>
                <div class="flex items-center gap-2 shrink-0 self-end sm:self-center">
                    ${cleanPhone ? `
                    <a href="${waLink}" target="_blank" class="px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-300 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors">
                        <i class="fa-brands fa-whatsapp text-emerald-600"></i> <span>Chat</span>
                    </a>` : ''}
                    ${markDoneBtn}
                </div>
            </div>
        `;
    }).join('');
}

function renderAccountHistory(history) {
    const container = document.getElementById('account-history-container');
    const empty = document.getElementById('account-history-empty');
    if (!container) return;

    if (!history.length) {
        container.innerHTML = '';
        if (empty) empty.classList.remove('hidden');
        return;
    }
    if (empty) empty.classList.add('hidden');

    container.innerHTML = history.map(h => {
        const isBuyer = h.role === 'Buyer';
        const roleBadge = isBuyer 
            ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800">You as Buyer</span>`
            : `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 text-purple-800">You as Seller</span>`;

        let statusText = h.deal_status === 'deal_made' ? 'Completed' : (h.deal_status === 'no_deal_refunded' ? 'Refunded' : 'Pending');

        return `
            <div class="bg-white rounded-2xl p-3 border border-slate-200/80 shadow-2xs flex items-center justify-between text-xs">
                <div class="min-w-0">
                    <div class="flex items-center gap-2">
                        <span class="font-bold text-slate-900 truncate">${escapeHtml(h.book_title)}</span>
                        ${roleBadge}
                    </div>
                    <div class="text-[11px] text-slate-500 mt-0.5">
                        With: ${escapeHtml(h.other_party_name)} (${h.other_party_phone}) • ${h.date}
                    </div>
                </div>
                <div class="text-right shrink-0">
                    <span class="font-extrabold ${statusText === 'Completed' ? 'text-emerald-700' : 'text-slate-600'}">${statusText}</span>
                </div>
            </div>
        `;
    }).join('');
}

function renderAccountReviews(reviews, prof) {
    const container = document.getElementById('account-reviews-container');
    const empty = document.getElementById('account-reviews-empty');
    const summaryScore = document.getElementById('account-reviews-summary-score');
    const summaryStars = document.getElementById('account-reviews-summary-stars');
    const summaryCount = document.getElementById('account-reviews-summary-count');

    if (summaryScore) summaryScore.textContent = (prof.rating || 5.0).toFixed(1);
    if (summaryStars) {
        const rounded = Math.round(prof.rating || 5);
        summaryStars.textContent = '★'.repeat(rounded) + '☆'.repeat(5 - rounded);
    }
    if (summaryCount) summaryCount.textContent = `Based on ${reviews.length} verified student reviews`;

    if (!container) return;

    if (!reviews.length) {
        container.innerHTML = '';
        if (empty) empty.classList.remove('hidden');
        return;
    }
    if (empty) empty.classList.add('hidden');

    container.innerHTML = reviews.map(r => {
        const stars = '★'.repeat(r.rating || 5) + '☆'.repeat(5 - (r.rating || 5));
        return `
            <div class="bg-white rounded-2xl p-3.5 border border-slate-200/80 shadow-2xs space-y-1.5">
                <div class="flex items-center justify-between">
                    <div class="flex items-center gap-2">
                        <span class="font-bold text-xs text-slate-900">${escapeHtml(r.buyer_name || 'Student')}</span>
                        <span class="text-amber-500 font-bold text-xs tracking-wider">${stars}</span>
                    </div>
                    <span class="text-[10px] text-slate-400 font-mono">${r.formatted_date || ''}</span>
                </div>
                ${r.listing_title ? `<div class="text-[11px] text-blue-700 font-medium">Book: ${escapeHtml(r.listing_title)}</div>` : ''}
                ${r.comment ? `<p class="text-xs text-slate-700 bg-slate-50 p-2 rounded-xl border border-slate-100 italic">"${escapeHtml(r.comment)}"</p>` : `<p class="text-[11px] text-slate-400 italic">No written comment provided.</p>`}
            </div>
        `;
    }).join('');
}

async function markListingSoldFromAccount(listingId) {
    if (!confirm("Are you sure you want to mark this book as SOLD? This will close any pending deals and stop buyer notifications.")) return;
    try {
        const res = await fetch(`/api/listings/${listingId}/mark-sold/`, {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' })
        });
        if (res.ok) {
            showToast("Listing marked as SOLD successfully.");
            await loadMyAccountData();
            if (typeof loadInitialData === 'function') loadInitialData();
            if (typeof loadMySellerListings === 'function') loadMySellerListings();
        } else {
            const data = await res.json().catch(() => ({}));
            alert(data.error || "Failed to mark as sold.");
        }
    } catch (err) {
        console.error("Error marking sold:", err);
    }
}
window.markListingSoldFromAccount = markListingSoldFromAccount;

async function relistListingFromAccount(listingId) {
    try {
        const res = await fetch(`/api/listings/${listingId}/toggle_status/`, {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' })
        });
        if (res.ok) {
            showToast("Book relisted as ACTIVE!");
            await loadMyAccountData();
            if (typeof loadInitialData === 'function') loadInitialData();
            if (typeof loadMySellerListings === 'function') loadMySellerListings();
        } else {
            const data = await res.json().catch(() => ({}));
            alert(data.error || "Failed to relist book.");
        }
    } catch (err) {
        console.error("Error relisting book:", err);
    }
}
window.relistListingFromAccount = relistListingFromAccount;

async function deleteListingFromAccount(listingId) {
    if (!confirm("Are you sure you want to delete this listing? This action cannot be undone.")) return;
    try {
        const res = await fetch(`/api/listings/${listingId}/delete/`, {
            method: 'DELETE',
            headers: getAuthHeaders()
        });
        if (res.ok) {
            showToast("Listing deleted.");
            await loadMyAccountData();
            if (typeof loadInitialData === 'function') loadInitialData();
            if (typeof loadMySellerListings === 'function') loadMySellerListings();
        } else {
            const data = await res.json().catch(() => ({}));
            alert(data.error || "Failed to delete listing.");
        }
    } catch (err) {
        console.error("Error deleting listing:", err);
    }
}
window.deleteListingFromAccount = deleteListingFromAccount;

function markDealDoneFromAccount(unlockId, buyerName) {
    openReviewModal(unlockId, buyerName);
}
window.markDealDoneFromAccount = markDealDoneFromAccount;

function openListBookFromAccount() {
    closeMyAccountModal();
    openSellSection();
}
window.openListBookFromAccount = openListBookFromAccount;

// =========================================================================
// Mandatory Non-Dismissible Deal Confirmation Lock System
// =========================================================================
let DEAL_LOCK_STATE = {
    isLocked: false,
    pendingDeals: [],
    currentIndex: 0
};

async function checkSellerPendingDeals() {
    if (!STATE.currentUser) {
        DEAL_LOCK_STATE.isLocked = false;
        DEAL_LOCK_STATE.pendingDeals = [];
        hideMandatoryDealLockModal();
        return false;
    }

    try {
        const res = await fetch('/api/seller/pending-deals/', {
            headers: getAuthHeaders()
        });
        const data = await res.json().catch(() => ({}));
        if ((res.status === 423 || data.locked) && data.pending_deals && data.pending_deals.length > 0) {
            DEAL_LOCK_STATE.isLocked = true;
            DEAL_LOCK_STATE.pendingDeals = data.pending_deals;
            DEAL_LOCK_STATE.currentIndex = 0;
            displayMandatoryDealLockModal();
            return true;
        } else {
            DEAL_LOCK_STATE.isLocked = false;
            DEAL_LOCK_STATE.pendingDeals = [];
            hideMandatoryDealLockModal();
            return false;
        }
    } catch (err) {
        console.warn("Error checking seller pending deals:", err);
        return false;
    }
}
window.checkSellerPendingDeals = checkSellerPendingDeals;

function displayMandatoryDealLockModal(deals) {
    if (deals && Array.isArray(deals)) {
        DEAL_LOCK_STATE.pendingDeals = deals;
        DEAL_LOCK_STATE.isLocked = deals.length > 0;
    }

    if (!DEAL_LOCK_STATE.pendingDeals || DEAL_LOCK_STATE.pendingDeals.length === 0) {
        hideMandatoryDealLockModal();
        return;
    }

    // Close all other dismissible modals to keep focus on mandatory lock
    if (typeof closeMyAccountModal === 'function') closeMyAccountModal();
    if (typeof closeAuthModal === 'function') closeAuthModal();
    if (typeof closeUnlockModal === 'function') closeUnlockModal();
    if (typeof closeEditListingModal === 'function') closeEditListingModal();
    if (typeof closeReviewModal === 'function') closeReviewModal();

    if (DEAL_LOCK_STATE.currentIndex >= DEAL_LOCK_STATE.pendingDeals.length) {
        DEAL_LOCK_STATE.currentIndex = 0;
    }

    const deal = DEAL_LOCK_STATE.pendingDeals[DEAL_LOCK_STATE.currentIndex];
    if (!deal) {
        hideMandatoryDealLockModal();
        return;
    }

    const modal = document.getElementById('mandatory-deal-lock-modal');
    if (!modal) return;

    // Populate data into the modal card
    const unlockIdInput = document.getElementById('deal-lock-current-unlock-id');
    if (unlockIdInput) unlockIdInput.value = deal.unlock_id;

    const badge = document.getElementById('deal-lock-progress-badge');
    if (badge) {
        badge.textContent = `Action Required: Deal ${DEAL_LOCK_STATE.currentIndex + 1} of ${DEAL_LOCK_STATE.pendingDeals.length}`;
    }

    const buyerName = document.getElementById('deal-lock-buyer-name');
    if (buyerName) buyerName.textContent = deal.buyer_name || 'Buyer';

    const bookTitle = document.getElementById('deal-lock-book-title');
    if (bookTitle) bookTitle.textContent = deal.book_title || 'Book';

    const cardTitle = document.getElementById('deal-lock-card-title');
    if (cardTitle) cardTitle.textContent = deal.book_title || 'Book';

    const cardPrice = document.getElementById('deal-lock-card-price');
    if (cardPrice) {
        cardPrice.textContent = deal.is_free ? 'FREE / Donation' : `Rs. ${deal.book_price || 0}`;
    }

    const cardBuyer = document.getElementById('deal-lock-card-buyer');
    if (cardBuyer) {
        cardBuyer.textContent = `Buyer: ${deal.buyer_name || 'Student'}${deal.buyer_city ? ' (' + deal.buyer_city + ')' : ''}`;
    }

    const cardPhone = document.getElementById('deal-lock-card-phone');
    if (cardPhone) cardPhone.textContent = deal.buyer_phone || '';

    const cardTime = document.getElementById('deal-lock-card-time');
    if (cardTime) {
        cardTime.textContent = deal.unlocked_at ? `Unlocked on ${deal.unlocked_at}` : 'Unlocked recently';
    }

    const coverImg = document.getElementById('deal-lock-book-cover');
    if (coverImg) {
        coverImg.src = deal.cover_image || 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=120';
        coverImg.alt = deal.book_title || 'Cover';
    }

    // Reset Reason input and UI
    hideDealLockNoSection();
    const reasonInput = document.getElementById('deal-lock-reason-input');
    if (reasonInput) reasonInput.value = '';

    modal.classList.remove('hidden');
    modal.style.display = 'flex';
}
window.displayMandatoryDealLockModal = displayMandatoryDealLockModal;

function hideMandatoryDealLockModal() {
    const modal = document.getElementById('mandatory-deal-lock-modal');
    if (modal) {
        modal.classList.add('hidden');
        modal.style.display = 'none';
    }
    DEAL_LOCK_STATE.isLocked = false;
}
window.hideMandatoryDealLockModal = hideMandatoryDealLockModal;

function showDealLockNoSection() {
    const noSec = document.getElementById('deal-lock-no-section');
    if (noSec) noSec.classList.remove('hidden');
    const input = document.getElementById('deal-lock-reason-input');
    if (input) input.focus();
}
window.showDealLockNoSection = showDealLockNoSection;

function hideDealLockNoSection() {
    const noSec = document.getElementById('deal-lock-no-section');
    if (noSec) noSec.classList.add('hidden');
}
window.hideDealLockNoSection = hideDealLockNoSection;

function setDealLockReason(reasonText) {
    const input = document.getElementById('deal-lock-reason-input');
    if (input) {
        input.value = reasonText;
        input.focus();
    }
}
window.setDealLockReason = setDealLockReason;

async function handleSellerDealResponse(responseType) {
    const unlockId = document.getElementById('deal-lock-current-unlock-id')?.value;
    if (!unlockId) {
        alert("Invalid deal reference.");
        return;
    }

    let reason = '';
    if (responseType === 'no') {
        const input = document.getElementById('deal-lock-reason-input');
        reason = input?.value?.trim() || '';
        if (!reason) {
            alert("Mandatory Reason Required: Please select or enter why the deal was not completed before submitting.");
            input?.focus();
            return;
        }
    }

    const btnYes = document.getElementById('btn-deal-lock-yes');
    const btnNo = document.getElementById('btn-deal-lock-no');
    const btnSubmitNo = document.getElementById('btn-deal-lock-submit-no');
    if (btnYes) btnYes.disabled = true;
    if (btnNo) btnNo.disabled = true;
    if (btnSubmitNo) btnSubmitNo.disabled = true;

    try {
        const csrfToken = getCookie('csrftoken');
        const headers = getAuthHeaders({ 'Content-Type': 'application/json' });
        if (csrfToken) headers['X-CSRFToken'] = csrfToken;

        const res = await fetch(`/api/seller/deals/${unlockId}/respond/`, {
            method: 'POST',
            headers: headers,
            body: JSON.stringify({
                response: responseType,
                reason: reason
            })
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
            alert(data.error || "Failed to submit deal confirmation.");
            return;
        }

        if (responseType === 'yes') {
            showToast("Deal confirmed as COMPLETED! Book marked as Sold.");
        } else {
            showToast("Deal recorded as Not Done.");
        }

        if (!data.locked || data.remaining_count === 0) {
            hideMandatoryDealLockModal();
            showToast("🎉 All pending deals confirmed! Your seller account is now fully unlocked.");
            if (typeof loadInitialData === 'function') loadInitialData();
            if (typeof loadMySellerListings === 'function') loadMySellerListings();
            if (typeof loadMyAccountData === 'function') loadMyAccountData();
        } else {
            // There are still more pending deals: refresh the list and show next
            await checkSellerPendingDeals();
        }
    } catch (err) {
        console.error("Error submitting deal response:", err);
        alert("Network error submitting deal response. Please try again.");
    } finally {
        if (btnYes) btnYes.disabled = false;
        if (btnNo) btnNo.disabled = false;
        if (btnSubmitNo) btnSubmitNo.disabled = false;
    }
}
window.handleSellerDealResponse = handleSellerDealResponse;

// Selling Flow with Multipart Image Upload & Interstitial Ad
function setSellIsbnStatus(message, tone = 'info') {
    const el = document.getElementById('sell-isbn-status');
    if (!el) return;
    if (!message) {
        el.classList.add('hidden');
        el.innerHTML = '';
        return;
    }
    const toneClasses = {
        info: 'bg-blue-50 text-blue-800 border-blue-200',
        success: 'bg-emerald-50 text-emerald-800 border-emerald-200',
        warn: 'bg-amber-50 text-amber-800 border-amber-200',
        error: 'bg-rose-50 text-rose-800 border-rose-200'
    };
    el.className = `mt-2 text-[11px] font-bold px-2.5 py-1.5 rounded-lg border ${toneClasses[tone] || toneClasses.info}`;
    el.innerHTML = message;
    el.classList.remove('hidden');
}
window.setSellIsbnStatus = setSellIsbnStatus;

function selectSellDropdownSmart(selectEl, targetValue, fallbackValue) {
    if (!selectEl) return;
    const raw = (targetValue || '').trim();
    const categoryAliases = {
        'Software Engineering': 'Engineering & IT',
        'Computer Science & IT': 'Engineering & IT',
        'Electrical & Mechanical Eng.': 'Engineering & IT',
        'Medical & MBBS / BDS': 'Medical & MBBS',
        'Urdu Literature & Novels': 'Novels & Literature',
        'General Fiction & Non-Fiction': 'Fiction & Novels',
        'Novels': 'Fiction & Novels',
        'Fiction': 'Fiction & Novels',
        'Story Books': 'Kids & Children',
        'Punjab Textbooks (Primary to FSc)': 'Punjab Board'
    };

    const candidates = [];
    if (raw) candidates.push(raw);
    if (raw && categoryAliases[raw]) candidates.push(categoryAliases[raw]);
    if (fallbackValue) candidates.push(fallbackValue);

    const options = Array.from(selectEl.options);
    for (const candidate of candidates) {
        const lower = candidate.toLowerCase();
        const exact = options.find(o => o.value.toLowerCase() === lower || o.text.toLowerCase() === lower);
        if (exact) {
            selectEl.value = exact.value;
            return;
        }
        const partial = options.find(o =>
            o.value.toLowerCase().includes(lower) ||
            lower.includes(o.value.toLowerCase()) ||
            o.text.toLowerCase().includes(lower)
        );
        if (partial) {
            selectEl.value = partial.value;
            return;
        }
    }
}

function applyBookDataToSellForm(b) {
    if (!b) return;
    const isFreeNow = Boolean(document.getElementById('sell-is-free-toggle')?.checked);

    const isbnEl = document.getElementById('sell-isbn-input');
    if (isbnEl && b.isbn) isbnEl.value = b.isbn;

    const titleEl = document.getElementById('sell-title-input');
    if (titleEl) titleEl.value = b.title || '';

    const authorEl = document.getElementById('sell-author-input');
    if (authorEl) authorEl.value = b.author || '';

    const subjectEl = document.getElementById('sell-subject-input');
    if (subjectEl) subjectEl.value = b.subject || '';

    const boardEl = document.getElementById('sell-board-select');
    selectSellDropdownSmart(boardEl, b.education_board, 'Higher Education / University');

    const classEl = document.getElementById('sell-class-select');
    selectSellDropdownSmart(classEl, b.grade_class, 'Bachelor / BS / Undergrad');

    const catEl = document.getElementById('sell-category-select');
    let catTarget = b.category || '';
    if (catTarget === 'FSc / Matric / O & A Level') {
        const bBoard = (b.education_board || '').toLowerCase();
        if (bBoard.includes('punjab')) catTarget = 'Punjab Board';
        else if (bBoard.includes('federal')) catTarget = 'Federal Board';
        else if (bBoard.includes('sindh') || bBoard.includes('kpk')) catTarget = 'Sindh & KPK';
        else catTarget = 'Punjab Board';
    }
    selectSellDropdownSmart(catEl, catTarget, 'University / Higher Ed');

    const photoInput = document.getElementById('sell-photo-input');
    if (photoInput) photoInput.value = b.cover_image || '';

    // Show auto-filled cover image preview if user has not manually picked a local photo
    if (b.cover_image && !window.currentBookPhotoFile) {
        const preview = document.getElementById('sell-image-preview');
        const img = document.getElementById('sell-preview-img');
        const filenameEl = document.getElementById('sell-preview-filename');
        const metaEl = document.getElementById('sell-preview-meta');
        if (img) img.src = b.cover_image;
        if (filenameEl) filenameEl.textContent = (b.title ? `${b.title.slice(0, 32)} Cover` : 'Scanned Book Cover');
        if (metaEl) metaEl.textContent = 'Auto-filled from ISBN metadata';
        if (preview) preview.classList.remove('hidden');
    }

    if (b.original_retail_price && parseFloat(b.original_retail_price) > 0) {
        const mrpInput = document.getElementById('sell-original-price-input');
        if (mrpInput) mrpInput.value = parseFloat(b.original_retail_price).toFixed(0);
    }

    // Preserve user's Sell vs Donate Free choice explicitly
    toggleSellFreeDonation(isFreeNow);
    if (typeof updateAiPriceAdvisor === 'function') {
        updateAiPriceAdvisor();
    }
    if (!isFreeNow) {
        const priceInput = document.getElementById('sell-price-input');
        if (priceInput && (!priceInput.value || parseFloat(priceInput.value) === 0)) {
            priceInput.value = CURRENT_AI_SUGGESTED_PRICE || 500;
        }
    }
}
window.applyBookDataToSellForm = applyBookDataToSellForm;

async function prefillSellForm(isbn, isDonation = false) {
    const donateMode = Boolean(isDonation);
    if (!STATE.currentUser) {
        window.openSellAfterAuth = true;
        window.pendingSellIsbn = isbn;
        window.pendingSellMode = donateMode ? 'donate' : 'sell';
        openAuthModal('register', 'Sign in or create your free Student Seller account (Name, Contact & City) to list books and manage orders.');
        return;
    }
    if (typeof checkSellerPendingDeals === 'function') {
        const isLocked = await checkSellerPendingDeals();
        if (isLocked) return;
    }
    switchTab('sell');
    toggleSellFreeDonation(donateMode);

    const cleanIsbn = String(isbn || '').trim().replace(/[^0-9X]/gi, '');
    const input = document.getElementById('sell-isbn-input');
    if (input) {
        input.value = cleanIsbn;
    }

    // Apply cached scan result immediately if it matches the clicked book
    if (STATE.currentScanResult && STATE.currentScanResult.book) {
        const cachedIsbn = String(STATE.currentScanResult.book.isbn || '').replace(/[^0-9X]/gi, '');
        if (!cleanIsbn || cachedIsbn === cleanIsbn) {
            applyBookDataToSellForm(STATE.currentScanResult.book);
            setSellIsbnStatus(`<i class="fa-solid fa-circle-check"></i> Auto-filled "${STATE.currentScanResult.book.title}" (${donateMode ? 'Donate Free Rs. 0' : 'Sell Mode'}).`, 'success');
            return;
        }
    }

    if (cleanIsbn) {
        await autoFetchBookForSell(cleanIsbn);
    }
}
window.prefillSellForm = prefillSellForm;

function renderSellPriceCompareCard(data) {
    const container = document.getElementById('sell-isbn-price-compare-container');
    if (!container) return;
    if (!data || !data.book) {
        container.classList.add('hidden');
        container.innerHTML = '';
        return;
    }

    const book = data.book;
    const stats = data.price_stats || {};
    const listings = data.listings || [];
    const safeTitle = escapeSearchHtml(book.title || 'Book');
    const safeAuthor = escapeSearchHtml(book.author || 'Unknown Author');

    container.classList.remove('hidden');
    container.innerHTML = `
        <div class="bg-white rounded-xl border border-blue-200 p-3 shadow-xs">
            <div class="flex items-start justify-between gap-2 pb-2 border-b border-slate-100">
                <div class="min-w-0">
                    <span class="text-[10px] font-extrabold uppercase tracking-wider text-blue-700 block">
                        <i class="fa-solid fa-chart-simple mr-1"></i> ISBN Price Check & Active Offers
                    </span>
                    <h4 class="text-xs font-black text-slate-900 truncate mt-0.5">${safeTitle}</h4>
                    <p class="text-[11px] text-slate-500 truncate">${safeAuthor} • ISBN: <span class="font-mono">${escapeSearchHtml(book.isbn || '')}</span></p>
                </div>
                <button type="button" onclick="document.getElementById('sell-isbn-price-compare-container')?.classList.add('hidden')"
                        class="w-6 h-6 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center text-xs shrink-0" title="Hide Price Comparison">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>

            ${stats.lowest_price ? `
                <div class="mt-2.5 bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 rounded-lg p-2.5 flex items-center justify-between gap-2">
                    <div>
                        <span class="text-[10px] text-blue-900 font-bold block">Lowest Used Market Price (${listings.length} ${listings.length === 1 ? 'offer' : 'offers'})</span>
                        <span class="text-sm font-black text-blue-950">Rs. ${parseFloat(stats.lowest_price).toFixed(0)}</span>
                    </div>
                    <div class="text-right">
                        <span class="text-[10px] text-slate-500 block">Retail MRP: Rs. ${parseFloat(stats.retail_price || 0).toFixed(0)}</span>
                        <span class="text-[10px] font-black text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded border border-emerald-300">Save ${stats.max_savings_percent || 0}%</span>
                    </div>
                </div>
            ` : `
                <div class="mt-2.5 bg-amber-50 border border-amber-200 text-amber-900 rounded-lg p-2 text-[11px] flex items-center gap-1.5">
                    <i class="fa-solid fa-circle-info text-amber-600"></i>
                    <span>No active seller offers yet — be the first to sell or donate it below!</span>
                </div>
            `}

            ${listings.length > 0 ? `
                <div class="mt-2 space-y-1.5 max-h-44 overflow-y-auto pr-0.5">
                    ${listings.slice(0, 4).map(l => {
                        const isFree = Boolean(l.is_free || parseFloat(l.price) === 0);
                        return `
                            <div class="p-2 bg-slate-50 rounded-lg border border-slate-200 flex items-center justify-between gap-2">
                                <div class="min-w-0">
                                    <div class="flex items-center gap-1.5 flex-wrap">
                                        <span class="font-bold text-[11px] text-slate-900 truncate">${escapeSearchHtml(l.seller_name || 'Seller')}</span>
                                        <span class="text-[10px] bg-slate-200 text-slate-700 px-1.5 py-0.5 rounded font-semibold">${escapeSearchHtml(l.condition || 'Good')}</span>
                                        ${isFree ? `<span class="text-[9px] bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded font-black">FREE</span>` : ''}
                                    </div>
                                    <span class="text-[10px] text-slate-500"><i class="fa-solid fa-location-dot text-blue-600"></i> ${escapeSearchHtml(l.city || '')}</span>
                                </div>
                                <div class="flex items-center gap-2 shrink-0">
                                    <span class="text-xs font-black ${isFree ? 'text-emerald-700' : 'text-blue-900'}">${isFree ? 'Rs. 0' : 'Rs. ' + parseFloat(l.price).toFixed(0)}</span>
                                    <button type="button" onclick="openUnlockModal(${l.id})"
                                            class="px-2.5 py-1 ${isFree ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-blue-600 hover:bg-blue-700'} text-white rounded-lg text-[10px] font-bold cursor-pointer">
                                        ${isFree ? 'Claim' : 'Unlock'}
                                    </button>
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>
            ` : ''}
        </div>
    `;
}
window.renderSellPriceCompareCard = renderSellPriceCompareCard;

async function autoFetchBookForSell(isbn) {
    const cleanIsbn = String(isbn || '').trim().replace(/[^0-9X]/gi, '');
    if (!cleanIsbn) {
        setSellIsbnStatus(`<i class="fa-solid fa-triangle-exclamation"></i> Please enter or scan a valid 10 or 13 digit ISBN.`, 'warn');
        return;
    }

    const isbnEl = document.getElementById('sell-isbn-input');
    if (isbnEl && isbnEl.value !== cleanIsbn) isbnEl.value = cleanIsbn;

    // Remember user's current Sell vs Donate mode before async fetch
    const preserveDonateMode = Boolean(document.getElementById('sell-is-free-toggle')?.checked);
    setSellIsbnStatus(`<i class="fa-solid fa-spinner fa-spin"></i> Looking up ISBN <span class="font-mono">${cleanIsbn}</span>...`, 'info');

    try {
        const res = await fetch(`/api/books/scan/?isbn=${encodeURIComponent(cleanIsbn)}`);
        const data = await res.json();
        if (res.ok && data && data.book) {
            STATE.currentScanResult = data;
            // Ensure mode wasn't changed unexpectedly and restore before applying
            const toggle = document.getElementById('sell-is-free-toggle');
            if (toggle && toggle.checked !== preserveDonateMode) {
                toggle.checked = preserveDonateMode;
            }
            applyBookDataToSellForm(data.book);
            renderSellPriceCompareCard(data);
            setSellIsbnStatus(`<i class="fa-solid fa-circle-check"></i> Auto-filled "${data.book.title}" by ${data.book.author || 'Unknown Author'}!`, 'success');
        } else {
            renderSellPriceCompareCard(null);
            setSellIsbnStatus(`<i class="fa-solid fa-circle-info"></i> ${data.error || 'No catalog match for this ISBN. Please fill Title & Author manually.'}`, 'warn');
        }
    } catch (e) {
        console.warn("Could not prefill", e);
        setSellIsbnStatus(`<i class="fa-solid fa-circle-xmark"></i> Network error looking up ISBN. Please fill details manually.`, 'error');
    }
}
window.autoFetchBookForSell = autoFetchBookForSell;

// ==========================================
// INLINE SELL FORM BARCODE SCANNER (Html5Qrcode + BarcodeDetector + Canvas Fallback)
// ==========================================
window._sellBarcodeStream = null;
window._sellBarcodeInterval = null;
window._sellHtml5Scanner = null;
window._sellScannerActive = false;

async function toggleSellBarcodeScanner() {
    if (window._sellScannerActive || window._sellBarcodeStream || window._sellHtml5Scanner) {
        await stopSellBarcodeScanner();
    } else {
        await startSellBarcodeScanner();
    }
}
window.toggleSellBarcodeScanner = toggleSellBarcodeScanner;

async function startSellBarcodeScanner() {
    // Stop main tab camera if running to avoid camera hardware lock
    if (typeof stopCameraScanner === 'function') {
        stopCameraScanner();
    }
    await stopSellBarcodeScanner(true);

    const box = document.getElementById('sell-barcode-scanner-box');
    const html5Container = document.getElementById('sell-html5-qrcode-reader');
    const video = document.getElementById('sell-scanner-video');
    const previewImg = document.getElementById('sell-scanner-preview-img');
    const idlePrompt = document.getElementById('sell-scanner-idle-prompt');
    const laser = document.getElementById('sell-scanner-laser');
    const guide = document.getElementById('sell-scanner-guide');
    const btnText = document.getElementById('sell-scan-btn-text');
    const btnIcon = document.getElementById('sell-scan-btn-icon');

    if (box) box.classList.remove('hidden');
    if (previewImg) previewImg.classList.add('hidden');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (idlePrompt) idlePrompt.classList.remove('hidden');
        setSellIsbnStatus(`<i class="fa-solid fa-triangle-exclamation"></i> Live camera requires HTTPS or browser camera support. Upload a Barcode Photo or enter ISBN manually.`, 'warn');
        return;
    }

    window._sellScannerActive = true;
    if (btnText) btnText.textContent = 'Stop Barcode Camera';
    if (btnIcon) btnIcon.className = 'fa-solid fa-video-slash';
    setSellIsbnStatus(`<i class="fa-solid fa-spinner fa-spin"></i> Requesting camera permission for ISBN barcode scan...`, 'info');

    // 1. Primary: Html5Qrcode (supports BarcodeDetector + ZXing across Android, iOS Safari, Desktop)
    if (typeof Html5Qrcode !== 'undefined' && html5Container) {
        try {
            if (idlePrompt) idlePrompt.classList.add('hidden');
            if (video) video.classList.add('hidden');
            html5Container.classList.remove('hidden');
            html5Container.innerHTML = '';

            const formats = (typeof Html5QrcodeSupportedFormats !== 'undefined')
                ? [
                    Html5QrcodeSupportedFormats.EAN_13,
                    Html5QrcodeSupportedFormats.EAN_8,
                    Html5QrcodeSupportedFormats.UPC_A,
                    Html5QrcodeSupportedFormats.UPC_E,
                    Html5QrcodeSupportedFormats.CODE_128,
                    Html5QrcodeSupportedFormats.CODE_39,
                ]
                : undefined;

            const scanner = new Html5Qrcode('sell-html5-qrcode-reader', {
                formatsToSupport: formats,
                experimentalFeatures: { useBarCodeDetectorIfSupported: true },
                verbose: false
            });
            window._sellHtml5Scanner = scanner;

            await scanner.start(
                { facingMode: 'environment' },
                { fps: 12, qrbox: { width: 250, height: 120 }, aspectRatio: 1.5 },
                (decodedText) => {
                    const clean = String(decodedText || '').replace(/[^0-9X]/gi, '');
                    if (clean.length >= 10) {
                        onSellBarcodeDetected(clean);
                    }
                },
                () => {}
            );
            setSellIsbnStatus(`<i class="fa-solid fa-camera"></i> Camera active — hold the book's ISBN barcode steady inside the frame.`, 'info');
            return;
        } catch (html5Err) {
            console.warn('Html5Qrcode start fallback:', html5Err);
            window._sellHtml5Scanner = null;
            html5Container.classList.add('hidden');
            html5Container.innerHTML = '';
            // If explicit permission denial or missing camera hardware, report clearly right away
            if (html5Err && /NotAllowed|Permission|NotFound|DevicesNotFound/i.test(String(html5Err.name || html5Err))) {
                window._sellScannerActive = false;
                if (idlePrompt) idlePrompt.classList.remove('hidden');
                if (btnText) btnText.textContent = '📷 Scan Book Barcode (Auto-Fill Details)';
                if (btnIcon) btnIcon.className = 'fa-solid fa-camera';
                const errMsg = /NotFound|DevicesNotFound/i.test(String(html5Err.name || html5Err))
                    ? 'No camera detected on this device. Upload a Barcode Photo or enter ISBN below.'
                    : 'Camera permission denied. Allow camera access in browser settings, or upload a Barcode Photo below.';
                setSellIsbnStatus(`<i class="fa-solid fa-triangle-exclamation"></i> ${errMsg}`, 'warn');
                return;
            }
        }
    }

    // 2. Fallback: Native getUserMedia + BarcodeDetector + 1D Canvas Decoder
    try {
        if (idlePrompt) idlePrompt.classList.add('hidden');
        if (video) video.classList.remove('hidden');
        if (laser) laser.classList.remove('hidden');
        if (guide) guide.classList.remove('hidden');

        const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }
        });
        window._sellBarcodeStream = stream;
        if (video) {
            video.srcObject = stream;
            await video.play().catch(() => {});
        }
        setSellIsbnStatus(`<i class="fa-solid fa-camera"></i> Camera active — align the book's ISBN barcode inside the frame.`, 'info');

        if (!STATE.barcodeDetector && 'BarcodeDetector' in window && typeof initBarcodeDetector === 'function') {
            await initBarcodeDetector();
        }

        if (window._sellBarcodeInterval) clearInterval(window._sellBarcodeInterval);
        window._sellBarcodeInterval = setInterval(async () => {
            if (!window._sellBarcodeStream || !video || video.readyState < 2) return;
            if (STATE.barcodeDetector) {
                try {
                    const barcodes = await STATE.barcodeDetector.detect(video);
                    if (barcodes && barcodes.length > 0) {
                        const clean = (barcodes[0].rawValue || '').replace(/[^0-9X]/gi, '');
                        if (clean.length >= 10) {
                            onSellBarcodeDetected(clean);
                            return;
                        }
                    }
                } catch (e) {}
            }
            const canvas = document.getElementById('sell-scanner-canvas');
            if (canvas && typeof decodeBarcodeFromCanvas === 'function') {
                try {
                    canvas.width = Math.min(video.videoWidth || 640, 640);
                    canvas.height = Math.min(video.videoHeight || 480, 480);
                    const ctx = canvas.getContext('2d', { willReadFrequently: true });
                    if (ctx) {
                        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                        const decoded = decodeBarcodeFromCanvas(canvas);
                        if (decoded && decoded.length >= 10) {
                            onSellBarcodeDetected(decoded);
                        }
                    }
                } catch (e) {}
            }
        }, 280);
    } catch (err) {
        console.warn('Sell barcode camera failed:', err);
        window._sellScannerActive = false;
        if (video) video.classList.add('hidden');
        if (laser) laser.classList.add('hidden');
        if (guide) guide.classList.add('hidden');
        if (idlePrompt) idlePrompt.classList.remove('hidden');
        if (btnText) btnText.textContent = '📷 Scan Book Barcode (Auto-Fill Details)';
        if (btnIcon) btnIcon.className = 'fa-solid fa-camera';
        const reason = /NotAllowed|Permission/i.test(String(err.name || err.message || ''))
            ? 'Camera permission denied. Please allow camera access, upload a Barcode Photo, or type ISBN below.'
            : `Camera unavailable (${err.name || 'Permission needed'}). Upload a Barcode Photo or enter ISBN manually.`;
        setSellIsbnStatus(`<i class="fa-solid fa-triangle-exclamation"></i> ${reason}`, 'warn');
    }
}
window.startSellBarcodeScanner = startSellBarcodeScanner;

async function stopSellBarcodeScanner(keepBoxOpen = false) {
    window._sellScannerActive = false;
    if (window._sellBarcodeInterval) {
        clearInterval(window._sellBarcodeInterval);
        window._sellBarcodeInterval = null;
    }
    if (window._sellHtml5Scanner) {
        const inst = window._sellHtml5Scanner;
        window._sellHtml5Scanner = null;
        try {
            await inst.stop();
        } catch (e) {}
        try {
            inst.clear();
        } catch (e) {}
    }
    const html5Container = document.getElementById('sell-html5-qrcode-reader');
    if (html5Container) {
        html5Container.classList.add('hidden');
        html5Container.innerHTML = '';
    }
    if (window._sellBarcodeStream) {
        window._sellBarcodeStream.getTracks().forEach(t => t.stop());
        window._sellBarcodeStream = null;
    }
    const video = document.getElementById('sell-scanner-video');
    if (video) {
        video.srcObject = null;
        video.classList.add('hidden');
    }
    const laser = document.getElementById('sell-scanner-laser');
    const guide = document.getElementById('sell-scanner-guide');
    const idlePrompt = document.getElementById('sell-scanner-idle-prompt');
    if (laser) laser.classList.add('hidden');
    if (guide) guide.classList.add('hidden');
    if (idlePrompt) idlePrompt.classList.remove('hidden');

    const box = document.getElementById('sell-barcode-scanner-box');
    if (box && !keepBoxOpen) box.classList.add('hidden');
    const btnText = document.getElementById('sell-scan-btn-text');
    const btnIcon = document.getElementById('sell-scan-btn-icon');
    if (btnText) btnText.textContent = '📷 Scan Book Barcode (Auto-Fill Details)';
    if (btnIcon) btnIcon.className = 'fa-solid fa-camera';
}
window.stopSellBarcodeScanner = stopSellBarcodeScanner;

async function onSellBarcodeDetected(isbn) {
    await stopSellBarcodeScanner(false);
    const isbnInput = document.getElementById('sell-isbn-input');
    if (isbnInput) isbnInput.value = isbn;
    await autoFetchBookForSell(isbn);
}

async function captureAndScanSellBarcode() {
    const activeVideo = document.querySelector('#sell-html5-qrcode-reader video') || document.getElementById('sell-scanner-video');
    const canvas = document.getElementById('sell-scanner-canvas');
    if (!activeVideo || !canvas || activeVideo.readyState < 2) {
        setSellIsbnStatus(`<i class="fa-solid fa-triangle-exclamation"></i> Camera is not active yet. Tap Start Live Camera or upload a Barcode Photo.`, 'warn');
        return;
    }
    canvas.width = activeVideo.videoWidth || 640;
    canvas.height = activeVideo.videoHeight || 480;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(activeVideo, 0, 0, canvas.width, canvas.height);

    // 1. Try Html5Qrcode.scanFile on captured snapshot blob
    if (typeof Html5Qrcode !== 'undefined') {
        try {
            const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
            if (blob) {
                const file = new File([blob], 'captured_barcode.jpg', { type: 'image/jpeg' });
                const tempScanner = new Html5Qrcode('sell-html5-file-scanner', { verbose: false });
                const decoded = await tempScanner.scanFile(file, false);
                try { tempScanner.clear(); } catch (e) {}
                const clean = String(decoded || '').replace(/[^0-9X]/gi, '');
                if (clean.length >= 10) {
                    onSellBarcodeDetected(clean);
                    return;
                }
            }
        } catch (e) {}
    }

    // 2. Native BarcodeDetector
    if (!STATE.barcodeDetector && 'BarcodeDetector' in window && typeof initBarcodeDetector === 'function') {
        await initBarcodeDetector();
    }
    if (STATE.barcodeDetector) {
        try {
            const barcodes = await STATE.barcodeDetector.detect(canvas);
            if (barcodes && barcodes.length > 0) {
                const clean = (barcodes[0].rawValue || '').replace(/[^0-9X]/gi, '');
                if (clean.length >= 10) {
                    onSellBarcodeDetected(clean);
                    return;
                }
            }
        } catch (e) {}
    }

    // 3. 1D Canvas fallback
    if (typeof decodeBarcodeFromCanvas === 'function') {
        const decoded = decodeBarcodeFromCanvas(canvas);
        if (decoded && decoded.length >= 10) {
            onSellBarcodeDetected(decoded);
            return;
        }
    }
    setSellIsbnStatus(`<i class="fa-solid fa-circle-question"></i> No barcode detected in frame. Move closer to the barcode or type ISBN manually.`, 'warn');
}
window.captureAndScanSellBarcode = captureAndScanSellBarcode;

async function handleSellBarcodeImageUpload(event) {
    const file = event.target.files && event.target.files[0];
    if (event && event.target) event.target.value = '';
    if (!file) return;

    await stopSellBarcodeScanner(false);
    setSellIsbnStatus(`<i class="fa-solid fa-spinner fa-spin"></i> Reading barcode from uploaded image (${escapeSearchHtml(file.name)})...`, 'info');

    // 1. Primary: Html5Qrcode.scanFile (works across all browsers & rotated/angled phone photos)
    if (typeof Html5Qrcode !== 'undefined') {
        let fileScanner = null;
        try {
            fileScanner = new Html5Qrcode('sell-html5-file-scanner', { verbose: false });
            const decodedText = await fileScanner.scanFile(file, false);
            const clean = String(decodedText || '').replace(/[^0-9X]/gi, '');
            if (clean.length >= 10) {
                try { fileScanner.clear(); } catch (e) {}
                onSellBarcodeDetected(clean);
                return;
            }
        } catch (err) {
            // Fall through to BarcodeDetector / Canvas / Filename
        } finally {
            if (fileScanner) {
                try { fileScanner.clear(); } catch (e) {}
            }
        }
    }

    // 2. Fallback: BarcodeDetector + 1D Canvas + Filename
    const reader = new FileReader();
    reader.onload = (e) => {
        const img = new Image();
        img.onload = async () => {
            const canvas = document.getElementById('sell-scanner-canvas');
            if (canvas) {
                canvas.width = img.naturalWidth || img.width;
                canvas.height = img.naturalHeight || img.height;
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                ctx.drawImage(img, 0, 0);
            }
            if (!STATE.barcodeDetector && 'BarcodeDetector' in window && typeof initBarcodeDetector === 'function') {
                await initBarcodeDetector();
            }
            if (STATE.barcodeDetector) {
                try {
                    const barcodes = await STATE.barcodeDetector.detect(img);
                    if (barcodes && barcodes.length > 0) {
                        const clean = (barcodes[0].rawValue || '').replace(/[^0-9X]/gi, '');
                        if (clean.length >= 10) {
                            onSellBarcodeDetected(clean);
                            return;
                        }
                    }
                } catch (err) {}
            }
            if (canvas && typeof decodeBarcodeFromCanvas === 'function') {
                const decoded = decodeBarcodeFromCanvas(canvas);
                if (decoded && decoded.length >= 10) {
                    onSellBarcodeDetected(decoded);
                    return;
                }
            }
            const filenameMatch = file.name.match(/(97[89][0-9]{10}|[0-9]{10})/);
            if (filenameMatch) {
                onSellBarcodeDetected(filenameMatch[1]);
                return;
            }
            setSellIsbnStatus(`<i class="fa-solid fa-triangle-exclamation"></i> Could not auto-detect barcode from photo. Please type the ISBN printed on the book.`, 'warn');
            document.getElementById('sell-isbn-input')?.focus();
        };
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
}
window.handleSellBarcodeImageUpload = handleSellBarcodeImageUpload;

function toggleSellFreeDonation(isFree) {
    const toggle = document.getElementById('sell-is-free-toggle');
    if (toggle && toggle.checked !== isFree) {
        toggle.checked = isFree;
    }

    const priceInput = document.getElementById('sell-price-input');
    const priceWrapper = document.getElementById('sell-price-wrapper');
    const priceLabel = document.getElementById('sell-price-label');
    const priceSublabel = document.getElementById('sell-price-sublabel');
    const submitText = document.getElementById('sell-submit-text');
    const advisorInsight = document.getElementById('ai-price-insight');
    const applyBtn = document.getElementById('apply-ai-price-btn');

    if (priceWrapper) {
        priceWrapper.classList.remove('hidden');
    }

    if (isFree) {
        if (priceInput) {
            priceInput.value = 0;
            priceInput.readOnly = true;
            priceInput.required = false;
            priceInput.min = '0';
            priceInput.classList.add('bg-emerald-50', 'text-emerald-700', 'font-black');
        }
        if (priceLabel) priceLabel.textContent = "🎁 Free Community Donation (Rs. 0)";
        if (priceSublabel) priceSublabel.textContent = "Giving back to students in need";
        if (priceWrapper) {
            priceWrapper.classList.remove('from-blue-50', 'to-indigo-50', 'border-blue-200');
            priceWrapper.classList.add('from-emerald-50', 'to-teal-50', 'border-emerald-300');
        }
        if (submitText) submitText.textContent = "🎁 List Book as Free Donation (Rs. 0)";
        if (advisorInsight) {
            advisorInsight.innerHTML = `AI Advisor: <span class="font-bold text-emerald-300" id="ai-price-num">Rs. 0</span> (Free Community Giveaway — Promoted with #1 priority on homepage!)`;
        }
        if (applyBtn) applyBtn.classList.add('hidden');
        const pdfBox = document.getElementById('sell-pdf-upload-box');
        if (pdfBox) {
            pdfBox.classList.remove('hidden');
            pdfBox.classList.add('border-emerald-300', 'bg-emerald-50/70');
            pdfBox.classList.remove('border-blue-200', 'bg-blue-50/60');
        }
    } else {
        if (priceInput) {
            priceInput.readOnly = false;
            priceInput.required = true;
            priceInput.min = '1';
            priceInput.classList.remove('bg-emerald-50', 'text-emerald-700');
        }
        if (typeof updateAiPriceAdvisor === 'function') {
            updateAiPriceAdvisor();
        }
        if (priceInput && (priceInput.value == 0 || priceInput.value === '')) {
            priceInput.value = CURRENT_AI_SUGGESTED_PRICE || 500;
        }
        if (priceLabel) priceLabel.textContent = "Your Selling Price (PKR) *";
        if (priceSublabel) priceSublabel.textContent = "You keep 100% of this amount";
        if (priceWrapper) {
            priceWrapper.classList.add('from-blue-50', 'to-indigo-50', 'border-blue-200');
            priceWrapper.classList.remove('from-emerald-50', 'to-teal-50', 'border-emerald-300');
        }
        if (submitText) submitText.textContent = "Publish Book for Sale";
        if (applyBtn) applyBtn.classList.remove('hidden');
        const pdfBox = document.getElementById('sell-pdf-upload-box');
        if (pdfBox) {
            pdfBox.classList.remove('hidden');
            pdfBox.classList.remove('border-emerald-300', 'bg-emerald-50/70');
            pdfBox.classList.add('border-blue-200', 'bg-blue-50/60');
        }
    }
}
window.toggleSellFreeDonation = toggleSellFreeDonation;

// ==========================================
// SELL FORM: BOOK PHOTO CAMERA & GALLERY
// ==========================================
window.currentBookPhotoFile = null;
window._bookWebcamStream = null;
window._bookWebcamCurrentDeviceId = null;

function isMobileUserAgent() {
    return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
           (navigator.maxTouchPoints && navigator.maxTouchPoints > 2 && /Macintosh/i.test(navigator.userAgent));
}

function openBookPhotoCamera() {
    // 1. Mobile devices: native rear camera via capture="environment"
    if (isMobileUserAgent()) {
        const cameraInput = document.getElementById('sell-camera-file');
        if (cameraInput) {
            cameraInput.click();
            return;
        }
    }

    // 2. Desktop: live webcam capture modal if getUserMedia is supported
    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        openBookWebcamModal();
    } else {
        // Fallback to camera or standard file input
        const cameraInput = document.getElementById('sell-camera-file');
        if (cameraInput) {
            cameraInput.click();
        } else {
            document.getElementById('sell-image-file')?.click();
        }
    }
}
window.openBookPhotoCamera = openBookPhotoCamera;

function openBookPhotoGallery() {
    const fileInput = document.getElementById('sell-image-file');
    if (fileInput) {
        fileInput.click();
    }
}
window.openBookPhotoGallery = openBookPhotoGallery;

function handleSelectedBookPhoto(file) {
    if (!file) return;

    // Check size limit: 5MB
    const MAX_SIZE = 5 * 1024 * 1024;
    if (file.size > MAX_SIZE) {
        alert(`The selected photo is too large (${(file.size / (1024 * 1024)).toFixed(2)} MB). Please select or take a photo under 5MB.`);
        return;
    }

    // Check file extension / MIME type
    const validTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
    const fileName = file.name || 'book_photo.jpg';
    const ext = fileName.includes('.') ? fileName.substring(fileName.lastIndexOf('.')).toLowerCase() : '.jpg';
    const validExts = ['.jpg', '.jpeg', '.png', '.webp'];

    if (file.type && !validTypes.includes(file.type) && !validExts.includes(ext)) {
        alert("Please select a valid image file (.jpg, .jpeg, .png, or .webp).");
        return;
    }

    // Store in global state
    window.currentBookPhotoFile = file;

    // Try synchronizing with the file inputs if supported
    try {
        const dt = new DataTransfer();
        dt.items.add(file);
        const imageInput = document.getElementById('sell-image-file');
        if (imageInput) imageInput.files = dt.files;
    } catch (e) {
        // DataTransfer may not be supported on all browsers
    }

    // Live preview update
    const reader = new FileReader();
    reader.onload = function(evt) {
        const preview = document.getElementById('sell-image-preview');
        const img = document.getElementById('sell-preview-img');
        const filenameEl = document.getElementById('sell-preview-filename');
        const metaEl = document.getElementById('sell-preview-meta');

        if (img) img.src = evt.target.result;
        if (filenameEl) filenameEl.textContent = fileName;
        if (metaEl) {
            const sizeKb = (file.size / 1024).toFixed(1);
            metaEl.textContent = `${sizeKb} KB · Ready for upload`;
        }
        if (preview) preview.classList.remove('hidden');
    };
    reader.readAsDataURL(file);
}
window.handleSelectedBookPhoto = handleSelectedBookPhoto;

function retakeBookPhoto() {
    openBookPhotoCamera();
}
window.retakeBookPhoto = retakeBookPhoto;

function removeBookPhoto() {
    window.currentBookPhotoFile = null;
    const imageInput = document.getElementById('sell-image-file');
    const cameraInput = document.getElementById('sell-camera-file');
    const photoInput = document.getElementById('sell-photo-input');
    const preview = document.getElementById('sell-image-preview');
    const img = document.getElementById('sell-preview-img');
    const filenameEl = document.getElementById('sell-preview-filename');
    const metaEl = document.getElementById('sell-preview-meta');

    if (imageInput) imageInput.value = '';
    if (cameraInput) cameraInput.value = '';
    if (photoInput) photoInput.value = '';
    if (img) img.src = '';
    if (filenameEl) filenameEl.textContent = '';
    if (metaEl) metaEl.textContent = '';
    if (preview) preview.classList.add('hidden');
}
window.removeBookPhoto = removeBookPhoto;

// ==========================================
// DESKTOP LIVE WEBCAM CAPTURE MODAL
// ==========================================
async function openBookWebcamModal() {
    const modal = document.getElementById('book-webcam-modal');
    const video = document.getElementById('book-webcam-video');
    const loading = document.getElementById('book-webcam-loading');
    const switchBtn = document.getElementById('book-webcam-switch-btn');

    if (!modal) return;
    modal.classList.remove('hidden');
    if (loading) loading.classList.remove('hidden');

    try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            throw new Error("Webcam not supported by browser");
        }

        try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            const videoDevices = devices.filter(d => d.kind === 'videoinput');
            if (switchBtn) {
                switchBtn.classList.toggle('hidden', videoDevices.length <= 1);
            }
        } catch (e) {}

        const constraints = {
            video: {
                facingMode: { ideal: 'environment' },
                width: { ideal: 1280 },
                height: { ideal: 720 }
            }
        };

        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        window._bookWebcamStream = stream;
        if (video) {
            video.srcObject = stream;
            await video.play().catch(e => console.warn("Video play error:", e));
        }
        if (loading) loading.classList.add('hidden');
    } catch (err) {
        console.warn("Desktop webcam unavailable, falling back to file picker:", err);
        closeBookWebcamModal();
        // Fallback to camera / file input
        const cameraInput = document.getElementById('sell-camera-file');
        if (cameraInput) {
            cameraInput.click();
        } else {
            document.getElementById('sell-image-file')?.click();
        }
    }
}
window.openBookWebcamModal = openBookWebcamModal;

function closeBookWebcamModal() {
    const modal = document.getElementById('book-webcam-modal');
    if (modal) modal.classList.add('hidden');

    if (window._bookWebcamStream) {
        window._bookWebcamStream.getTracks().forEach(track => track.stop());
        window._bookWebcamStream = null;
    }
    const video = document.getElementById('book-webcam-video');
    if (video) video.srcObject = null;
}
window.closeBookWebcamModal = closeBookWebcamModal;

async function switchBookWebcamCamera() {
    try {
        if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoDevices = devices.filter(d => d.kind === 'videoinput');
        if (videoDevices.length <= 1) return;

        const currentId = window._bookWebcamCurrentDeviceId;
        let nextIndex = 0;
        if (currentId) {
            const currentIndex = videoDevices.findIndex(d => d.deviceId === currentId);
            if (currentIndex !== -1) {
                nextIndex = (currentIndex + 1) % videoDevices.length;
            }
        }
        const nextDevice = videoDevices[nextIndex];
        window._bookWebcamCurrentDeviceId = nextDevice.deviceId;

        if (window._bookWebcamStream) {
            window._bookWebcamStream.getTracks().forEach(track => track.stop());
            window._bookWebcamStream = null;
        }

        const stream = await navigator.mediaDevices.getUserMedia({
            video: {
                deviceId: { exact: nextDevice.deviceId },
                width: { ideal: 1280 },
                height: { ideal: 720 }
            }
        });
        window._bookWebcamStream = stream;
        const video = document.getElementById('book-webcam-video');
        if (video) {
            video.srcObject = stream;
            await video.play().catch(e => console.warn(e));
        }
    } catch (e) {
        console.warn("Failed to switch camera:", e);
    }
}
window.switchBookWebcamCamera = switchBookWebcamCamera;

function captureBookWebcamPhoto() {
    const video = document.getElementById('book-webcam-video');
    if (!video || !video.videoWidth) {
        alert("Camera stream is not ready yet. Please wait a moment.");
        return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob((blob) => {
        if (!blob) {
            alert("Failed to capture image from camera.");
            return;
        }
        const fileName = `book_photo_${Date.now()}.jpg`;
        const file = new File([blob], fileName, { type: 'image/jpeg' });
        handleSelectedBookPhoto(file);
        closeBookWebcamModal();
    }, 'image/jpeg', 0.92);
}
window.captureBookWebcamPhoto = captureBookWebcamPhoto;

const MAX_SOFT_COPY_PDF_BYTES = 5 * 1024 * 1024;
const PDF_TOO_LARGE_MSG = "File too large! Maximum allowed size is 5 MB so only concise notes or original writings can be uploaded.";

function showSellPdfError(msg) {
    const errEl = document.getElementById('sell-pdf-error');
    if (errEl) {
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
    }
}

function clearSellPdfError() {
    const errEl = document.getElementById('sell-pdf-error');
    if (errEl) {
        errEl.textContent = '';
        errEl.classList.add('hidden');
    }
}

function clearSellPdfSelection() {
    window.currentSelectedPdfFile = null;
    const pdfInput1 = document.getElementById('sell-pdf-file');
    if (pdfInput1) pdfInput1.value = '';
    const pdfInput2 = document.getElementById('sell-pdf-file-input');
    if (pdfInput2) pdfInput2.value = '';
    document.getElementById('sell-pdf-selected-badge')?.classList.add('hidden');
}

async function handleCreateListingSubmit(e) {
    e.preventDefault();
    if (!STATE.currentUser) {
        window.openSellAfterAuth = true;
        openAuthModal('register', 'Sign in or create your free Student Seller account (Name, Contact & City) to publish your book.');
        return;
    }

    const form = document.getElementById('sell-book-form');
    const isFree = document.getElementById('sell-is-free-toggle')?.checked || false;
    const targetAgeGroup = document.getElementById('sell-age-group-select')?.value || 'all';

    clearSellPdfError();
    const pdfFile = window.currentSelectedPdfFile || 
                    document.getElementById('sell-pdf-file')?.files?.[0] || 
                    document.getElementById('sell-pdf-file-input')?.files?.[0];

    if (pdfFile) {
        if (pdfFile.size > MAX_SOFT_COPY_PDF_BYTES) {
            clearSellPdfSelection();
            showSellPdfError(PDF_TOO_LARGE_MSG);
            const pdfInput = document.getElementById('sell-pdf-file');
            if (pdfInput) pdfInput.focus();
            return;
        }
        const copyrightCheckbox = document.getElementById('sell-pdf-copyright-confirm');
        const copyrightLabel = document.getElementById('sell-pdf-copyright-label');
        if (!copyrightCheckbox || !copyrightCheckbox.checked) {
            if (copyrightLabel) {
                copyrightLabel.classList.add('border-rose-500', 'bg-rose-50', 'ring-2', 'ring-rose-300');
            }
            if (copyrightCheckbox) copyrightCheckbox.focus();
            showSellPdfError("Copyright Certification Required: Please check the box certifying this PDF contains ONLY your own notes, solved MCQs, or original writing.");
            return;
        }
        if (copyrightLabel) {
            copyrightLabel.classList.remove('border-rose-500', 'bg-rose-50', 'ring-2', 'ring-rose-300');
        }
    }

    // Intelligently auto-populate title from PDF filename if empty
    let titleVal = (document.getElementById('sell-title-input')?.value || '').trim();
    if (!titleVal && pdfFile) {
        let cleanName = pdfFile.name.replace(/\.pdf$/i, '').replace(/[\(\[\{]\d+[\)\]\}]/g, '').replace(/[_\-]+/g, ' ').trim();
        titleVal = cleanName || pdfFile.name;
        const titleEl = document.getElementById('sell-title-input');
        if (titleEl) titleEl.value = titleVal;
    }

    // Default author to seller name or Community Donor if empty
    let authorVal = (document.getElementById('sell-author-input')?.value || '').trim();
    if (!authorVal) {
        authorVal = (STATE.currentUser && STATE.currentUser.full_name) ? STATE.currentUser.full_name : 'Community Donor';
        const authorEl = document.getElementById('sell-author-input');
        if (authorEl) authorEl.value = authorVal;
    }

    const priceInputEl = document.getElementById('sell-price-input');
    const rawSellPrice = parseFloat(priceInputEl?.value || '');
    if (!isFree && (!Number.isFinite(rawSellPrice) || rawSellPrice <= 0)) {
        alert("Please enter a valid selling price (greater than Rs. 0), or toggle 'Donate This Book for Free (Rs. 0)'.");
        if (priceInputEl) priceInputEl.focus();
        return;
    }

    const formData = form ? new FormData(form) : new FormData();
    formData.set('seller_id', STATE.currentUser.id);
    formData.set('isbn', (document.getElementById('sell-isbn-input')?.value || '').trim());
    formData.set('title', titleVal);
    formData.set('author', authorVal);
    formData.set('price', isFree ? '0' : String(rawSellPrice));
    formData.set('is_free', isFree ? 'true' : 'false');
    formData.set('target_age_group', targetAgeGroup);
    formData.set('condition', document.getElementById('sell-condition-select')?.value || 'Good');
    formData.set('city', document.getElementById('sell-city-select')?.value || 'Islamabad');
    formData.set('pickup_location', document.getElementById('sell-pickup-input')?.value || '');
    formData.set('description', document.getElementById('sell-desc-input')?.value || '');
    formData.set('category', document.getElementById('sell-category-select')?.value || 'General');
    formData.set('education_board', document.getElementById('sell-board-select')?.value || 'Higher Education / University');
    formData.set('grade_class', document.getElementById('sell-class-select')?.value || 'Bachelor / BS / Undergrad');
    formData.set('subject', (document.getElementById('sell-subject-input')?.value || '').trim());
    formData.set('photo_url', document.getElementById('sell-photo-input')?.value || '');

    const imageFile = window.currentBookPhotoFile || 
                      document.getElementById('sell-camera-file')?.files[0] || 
                      document.getElementById('sell-image-file')?.files[0];
    if (imageFile) {
        formData.set('image', imageFile, imageFile.name || 'book_photo.jpg');
    }

    if (pdfFile) {
        formData.set('soft_copy_pdf', pdfFile, pdfFile.name || 'document.pdf');
        formData.set('pdf_file', pdfFile, pdfFile.name || 'document.pdf');
        formData.set('has_pdf_selected', '1');
        formData.set('copyright_confirmed', '1');
        formData.set('pdf_copyright_confirmed', '1');
    } else {
        formData.delete('copyright_confirmed');
        formData.delete('pdf_copyright_confirmed');
    }

    try {
        const reqHeaders = getAuthHeaders();
        delete reqHeaders['Content-Type'];
        delete reqHeaders['content-type'];

        const res = await fetch('/api/listings/create/', {
            method: 'POST',
            credentials: 'include',
            headers: reqHeaders,
            body: formData
        });

        const data = await res.json().catch(() => ({}));
        if (res.ok) {
            const publishedListing = data.listing;
            if (publishedListing) {
                publishedListing.is_just_scanned = true;
                if (!STATE.allListings) STATE.allListings = [];
                STATE.allListings = [publishedListing, ...STATE.allListings.filter(l => l.id !== publishedListing.id)];
                STATE.listings = STATE.allListings;
                renderShelves(STATE.allListings);
                renderListings(STATE.listings);
            } else {
                // Refresh catalog listings
                try {
                    const listRes = await fetch('/api/listings/');
                    if (listRes.ok) {
                        STATE.allListings = await listRes.json();
                        STATE.listings = STATE.allListings;
                    }
                } catch (err) {}
            }

            // Clean up photo preview, pdf input, barcode scanner, and form
            removeBookPhoto();
            clearSellPdfSelection();
            clearSellPdfError();
            if (typeof stopSellBarcodeScanner === 'function') stopSellBarcodeScanner();
            if (typeof setSellIsbnStatus === 'function') setSellIsbnStatus('');
            if (typeof renderSellPriceCompareCard === 'function') renderSellPriceCompareCard(null);
            const sellIsbnEl = document.getElementById('sell-isbn-input');
            if (sellIsbnEl) sellIsbnEl.value = '';
            const copyrightCheckbox = document.getElementById('sell-pdf-copyright-confirm');
            if (copyrightCheckbox) copyrightCheckbox.checked = false;
            const copyrightLabel = document.getElementById('sell-pdf-copyright-label');
            if (copyrightLabel) copyrightLabel.classList.remove('border-rose-500', 'bg-rose-50', 'ring-2', 'ring-rose-300');
            document.getElementById('sell-book-form')?.reset();

            if (data.interstitial_ad) {
                window.lastPublishedListing = publishedListing;
                showInterstitialAd(data.interstitial_ad);
            } else {
                displayRecentlyPublishedBook(publishedListing);
            }
            loadMySellerListings();
            loadAiRecommendations();
        } else {
            if (res.status === 423 || data.locked) {
                if (data.pending_deals && data.pending_deals.length > 0 && typeof displayMandatoryDealLockModal === 'function') {
                    displayMandatoryDealLockModal(data.pending_deals);
                } else if (typeof checkSellerPendingDeals === 'function') {
                    await checkSellerPendingDeals();
                }
                alert(data.error || "Action Required: You have pending deals that require confirmation before you can list new books.");
                return;
            }
            const errMsg = data.error || data.detail || (typeof data === 'string' ? data : (data.message || "Failed to publish listing. Please check required fields and try again."));
            if (res.status === 400 && /pdf|copyright|5\s*mb|commercial/i.test(errMsg)) {
                showSellPdfError(errMsg);
            }
            alert(errMsg);
        }
    } catch (err) {
        console.error("Listing creation error:", err);
        alert(err.message || "Listing creation network error. Please try again.");
    }
}

function displayRecentlyPublishedBook(listing) {
    if (!listing) return;
    const strip = document.getElementById('recently-published-strip');
    const container = document.getElementById('recently-published-card-container');
    if (!strip || !container) return;

    listing.is_just_scanned = true;
    container.innerHTML = `
        <div class="col-span-full sm:col-span-1 max-w-xs">
            ${createBookCardHtml(listing, { highlightNew: true })}
        </div>
        <div class="col-span-full sm:col-span-3 flex flex-col justify-center gap-2.5 p-3 sm:p-5 bg-white/80 backdrop-blur-xs rounded-2xl border border-emerald-200">
            <div class="flex items-center gap-2">
                <span class="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center text-xs font-bold shrink-0">
                    <i class="fa-solid fa-check"></i>
                </span>
                <h4 class="font-black text-slate-900 text-sm sm:text-base">Listing Published Successfully!</h4>
            </div>
            <p class="text-xs text-slate-600 leading-relaxed">
                Your book <strong class="text-slate-900 font-bold">"${escapeSearchHtml(listing.book?.title || listing.title || 'Untitled')}"</strong> is now live at the very top of the marketplace and placed first on its matching shelf. Buyers across Pakistan can now view and claim it.
            </p>
            <div class="flex items-center gap-2 mt-1">
                <button type="button" onclick="openUnlockModal(${listing.id})" class="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl transition-all shadow-xs flex items-center gap-1.5 cursor-pointer">
                    <i class="fa-solid fa-eye text-xs"></i> View Listing Details
                </button>
                <button type="button" onclick="dismissRecentlyPublishedStrip()" class="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl transition-all cursor-pointer">
                    Dismiss
                </button>
            </div>
        </div>
    `;
    strip.classList.remove('hidden');
    strip.style.removeProperty('display');

    switchTab('home');

    // Smooth scroll to top of the marketplace where the strip is
    setTimeout(() => {
        strip.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 200);

    if (typeof showToast === 'function') {
        showToast(`🎉 "${listing.book?.title || 'Your book'}" is now live at the top of the marketplace!`, 'success');
    }
}
window.displayRecentlyPublishedBook = displayRecentlyPublishedBook;

function dismissRecentlyPublishedStrip() {
    const strip = document.getElementById('recently-published-strip');
    if (strip) {
        strip.classList.add('hidden');
        strip.style.setProperty('display', 'none', 'important');
        const container = document.getElementById('recently-published-card-container');
        if (container) container.innerHTML = '';
    }
}
window.dismissRecentlyPublishedStrip = dismissRecentlyPublishedStrip;

function showInterstitialAd(ad) {
    const modal = document.getElementById('interstitial-ad-modal');
    if (!modal) {
        if (window.lastPublishedListing) {
            displayRecentlyPublishedBook(window.lastPublishedListing);
            window.lastPublishedListing = null;
        } else {
            alert("Book listed successfully!");
            switchTab('home');
        }
        return;
    }

    document.getElementById('ad-sponsor-name').textContent = ad.sponsor_name;
    document.getElementById('ad-headline').textContent = ad.headline;
    document.getElementById('ad-image').src = ad.image_url;

    modal.classList.remove('hidden');

    let countdown = 3;
    const closeBtn = document.getElementById('ad-close-btn');
    closeBtn.disabled = true;
    closeBtn.textContent = `Skip Ad in ${countdown}s`;

    const timer = setInterval(() => {
        countdown--;
        if (countdown <= 0) {
            clearInterval(timer);
            closeBtn.disabled = false;
            closeBtn.textContent = "Continue to My Listing";
        } else {
            closeBtn.textContent = `Skip Ad in ${countdown}s`;
        }
    }, 1000);
}

function closeInterstitialAd() {
    const modal = document.getElementById('interstitial-ad-modal');
    if (modal) modal.classList.add('hidden');
    switchTab('home');
    if (window.lastPublishedListing) {
        displayRecentlyPublishedBook(window.lastPublishedListing);
        window.lastPublishedListing = null;
    }
}
window.closeInterstitialAd = closeInterstitialAd;

// Search and Filter logic
const debouncedApplyFilters = debounce(() => applyFilters(false), 250);

function escapeSearchHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function setupEventListeners() {
    const searchInput = document.getElementById('search-input');
    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            const val = (e.target.value || '').trim();
            const clearBtn = document.getElementById('search-clear-input-btn');
            if (clearBtn) {
                if (val.length > 0) clearBtn.classList.remove('hidden');
                else clearBtn.classList.add('hidden');
            }
            debouncedApplyFilters();
        });
        searchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                applyFilters(true);
            }
        });
    }

    const searchSubmitBtn = document.getElementById('search-submit-btn');
    if (searchSubmitBtn) {
        searchSubmitBtn.addEventListener('click', (e) => {
            e.preventDefault();
            applyFilters(true);
        });
    }

    const catSelect = document.getElementById('filter-category');
    if (catSelect) catSelect.addEventListener('change', () => applyFilters(true));

    const citySelect = document.getElementById('filter-city');
    if (citySelect) citySelect.addEventListener('change', () => applyFilters(true));

    const condSelect = document.getElementById('filter-condition');
    if (condSelect) condSelect.addEventListener('change', () => applyFilters(true));

    const boardSelect = document.getElementById('filter-board');
    if (boardSelect) boardSelect.addEventListener('change', () => applyFilters(true));

    const classSelect = document.getElementById('filter-class');
    if (classSelect) classSelect.addEventListener('change', () => applyFilters(true));

    const sortSelect = document.getElementById('filter-sort');
    if (sortSelect) sortSelect.addEventListener('change', () => applyFilters(true));

    const sellForm = document.getElementById('sell-book-form');
    if (sellForm) sellForm.addEventListener('submit', handleCreateListingSubmit);

    window.currentSelectedPdfFile = null;
    const sellPdfInput = document.getElementById('sell-pdf-file');
    if (sellPdfInput) {
        sellPdfInput.addEventListener('change', (e) => {
            const badge = document.getElementById('sell-pdf-selected-badge');
            const display = document.getElementById('sell-pdf-filename-display');
            clearSellPdfError();
            if (e.target.files && e.target.files.length > 0) {
                const file = e.target.files[0];
                if (file.size > MAX_SOFT_COPY_PDF_BYTES) {
                    e.target.value = '';
                    window.currentSelectedPdfFile = null;
                    if (badge) badge.classList.add('hidden');
                    showSellPdfError(PDF_TOO_LARGE_MSG);
                    return;
                }
                window.currentSelectedPdfFile = file;
                const sizeMb = (file.size / (1024 * 1024)).toFixed(2);
                if (display) display.textContent = `${file.name} (${sizeMb} MB) — Ready to upload`;
                if (badge) badge.classList.remove('hidden');

                // Intelligently auto-populate title & author if empty so donation listing is effortless
                const titleInput = document.getElementById('sell-title-input');
                if (titleInput && !titleInput.value.trim()) {
                    let clean = file.name.replace(/\.pdf$/i, '').replace(/[\(\[\{]\d+[\)\]\}]/g, '').replace(/[_\-]+/g, ' ').trim();
                    titleInput.value = clean || file.name;
                }
                const authorInput = document.getElementById('sell-author-input');
                if (authorInput && !authorInput.value.trim()) {
                    authorInput.value = (STATE.currentUser && STATE.currentUser.full_name) ? STATE.currentUser.full_name : 'Community Donor';
                }
            } else {
                window.currentSelectedPdfFile = null;
                if (badge) badge.classList.add('hidden');
            }
        });
    }

    // Wire top Hero and Quick Action buttons (Scan, Sell, Deals)
    const heroScanBtn = document.getElementById('hero-scan-btn');
    if (heroScanBtn) {
        heroScanBtn.addEventListener('click', (e) => {
            e.preventDefault();
            openBarcodeScanner();
        });
    }

    const navScanBtn = document.getElementById('nav-scan-btn');
    if (navScanBtn) {
        navScanBtn.addEventListener('click', (e) => {
            e.preventDefault();
            openBarcodeScanner();
        });
    }

    const manualLookupBtn = document.getElementById('manual-lookup-btn');
    if (manualLookupBtn) {
        manualLookupBtn.addEventListener('click', (e) => {
            e.preventDefault();
            const input = document.getElementById('manual-isbn-input');
            if (input) scanIsbnQuery(input.value);
        });
    }

    const manualIsbnInput = document.getElementById('manual-isbn-input');
    if (manualIsbnInput) {
        manualIsbnInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                scanIsbnQuery(manualIsbnInput.value);
            }
        });
    }

    const scanFileInput = document.getElementById('scan-file-input');
    if (scanFileInput) {
        scanFileInput.addEventListener('change', handleScanImageUpload);
    }

    const sellImageFile = document.getElementById('sell-image-file');
    if (sellImageFile) {
        sellImageFile.addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            if (file) handleSelectedBookPhoto(file);
        });
    }

    const sellCameraFile = document.getElementById('sell-camera-file');
    if (sellCameraFile) {
        sellCameraFile.addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            if (file) handleSelectedBookPhoto(file);
        });
    }

    const heroSellBtn = document.getElementById('hero-sell-btn');
    if (heroSellBtn) {
        heroSellBtn.addEventListener('click', (e) => {
            e.preventDefault();
            openSellSection();
        });
    }

    const quickScanCard = document.getElementById('quick-scan-card');
    if (quickScanCard) {
        quickScanCard.addEventListener('click', (e) => {
            e.preventDefault();
            openBarcodeScanner();
        });
    }

    const quickSellCard = document.getElementById('quick-sell-card');
    if (quickSellCard) {
        quickSellCard.addEventListener('click', (e) => {
            e.preventDefault();
            openSellSection();
        });
    }

    const quickDealsCard = document.getElementById('quick-deals-card');
    if (quickDealsCard) {
        quickDealsCard.addEventListener('click', (e) => {
            e.preventDefault();
            openDealsSection();
        });
    }
}

function collapseRepeatedChars(str) {
    return String(str || '').toLowerCase().replace(/(.)\1+/g, '$1');
}

function sequenceMatcherRatio(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    function longestMatch(l1, h1, l2, h2) {
        let bestLen = 0, bestI = l1, bestJ = l2;
        const dp = new Array(h2 - l2 + 1).fill(0);
        for (let i = l1; i < h1; i++) {
            let prev = 0;
            for (let j = l2; j < h2; j++) {
                const idx = j - l2 + 1;
                const cur = dp[idx];
                if (a[i] === b[j]) {
                    const len = prev + 1;
                    dp[idx] = len;
                    if (len > bestLen) {
                        bestLen = len;
                        bestI = i - len + 1;
                        bestJ = j - len + 1;
                    }
                } else {
                    dp[idx] = 0;
                }
                prev = cur;
            }
        }
        return [bestI, bestJ, bestLen];
    }
    function matchCount(l1, h1, l2, h2) {
        if (l1 >= h1 || l2 >= h2) return 0;
        const [i, j, size] = longestMatch(l1, h1, l2, h2);
        if (size === 0) return 0;
        return size + matchCount(l1, i, l2, j) + matchCount(i + size, h1, j + size, h2);
    }
    return (2.0 * matchCount(0, a.length, 0, b.length)) / (a.length + b.length);
}

function fuzzyTokenSimilarity(qTok, cTok) {
    if (!qTok || !cTok) return 0;
    if (qTok === cTok) return 1.0;
    if (qTok.length >= 4 && (cTok.includes(qTok) || qTok.includes(cTok))) return 0.92;
    const qNorm = collapseRepeatedChars(qTok);
    const cNorm = collapseRepeatedChars(cTok);
    if (qNorm === cNorm) return 0.95;
    if (qNorm.length >= 4 && cNorm.length >= 4 && (cNorm.includes(qNorm) || qNorm.includes(cNorm))) return 0.88;
    if (qTok.length < 4 || cTok.length < 4) return 0;
    return Math.max(sequenceMatcherRatio(qTok, cTok), sequenceMatcherRatio(qNorm, cNorm));
}

function jsFuzzyFilterAndRankListings(listings, q, filters = {}) {
    if (!Array.isArray(listings)) return [];
    const { category = 'All', city = 'All', condition = 'All', board = 'All', gradeClass = 'All', sort = 'newest' } = filters;

    let items = listings.filter(item => {
        if (!item || !item.book) return false;
        const b = item.book;
        if (category && !['All', 'All Books', 'All Categories'].includes(category)) {
            if (category === 'Free Study PDFs') {
                if (!(item.is_free || parseFloat(item.price) === 0 || b.category === 'Free Study PDFs' || item.has_pdf)) return false;
            } else if (category === 'Punjab Board') {
                if (b.education_board !== 'Punjab Board' && !['Punjab Board', 'Punjab Textbooks (Primary to FSc)'].includes(b.category)) return false;
            } else if (category === 'Federal Board') {
                if (b.education_board !== 'Federal Board' && b.category !== 'Federal Board') return false;
            } else if (category === 'Sindh & KPK') {
                if (!['Sindh Board', 'KPK Board'].includes(b.education_board) && b.category !== 'Sindh & KPK') return false;
            } else if (b.category !== category && !(b.category || '').toLowerCase().includes(category.toLowerCase())) {
                return false;
            }
        }
        if (city && city !== 'All' && city !== 'all' && (item.city || '').toLowerCase() !== city.toLowerCase()) return false;
        if (condition && condition !== 'All' && item.condition !== condition) return false;
        if (board && board !== 'All' && b.education_board !== board) return false;
        if (gradeClass && gradeClass !== 'All' && b.grade_class !== gradeClass) return false;
        return true;
    });

    const query = (q || '').trim().toLowerCase();
    if (query) {
        const words = [...new Set(query.split(/\s+/).filter(Boolean))];
        const scored = [];
        for (const item of items) {
            const b = item.book || {};
            const titleL = (b.title || '').toLowerCase();
            const subjectL = (b.subject || '').toLowerCase();
            const authorL = (b.author || '').toLowerCase();
            const categoryL = (b.category || '').toLowerCase();
            const boardL = (b.education_board || '').toLowerCase();
            const gradeL = (b.grade_class || '').toLowerCase();
            const cityL = (item.city || '').toLowerCase();
            const isbnL = (b.isbn || '').toLowerCase();
            const descL = `${b.description || ''} ${item.description || ''} ${item.pickup_location || ''}`.toLowerCase();

            const weightedFields = [
                [titleL, 32], [subjectL, 24], [authorL, 22], [categoryL, 18],
                [boardL, 15], [gradeL, 15], [cityL, 15], [isbnL, 25], [descL, 8]
            ];
            const fuzzyTokens = `${titleL} ${subjectL} ${authorL}`.match(/[a-z0-9]+/g) || [];
            const extraTokens = `${categoryL} ${boardL} ${gradeL} ${cityL}`.match(/[a-z0-9]+/g) || [];

            let matchedTokens = 0;
            let exactTokens = 0;
            let totalScore = 0;

            for (const w of words) {
                let bestScore = 0;
                let isExact = false;
                for (const [text, weight] of weightedFields) {
                    if (text && text.includes(w)) {
                        isExact = true;
                        if (weight > bestScore) bestScore = weight;
                    }
                }
                if (!isExact) {
                    let bestRatio = 0;
                    for (const ct of fuzzyTokens) {
                        const r = fuzzyTokenSimilarity(w, ct);
                        if (r > bestRatio) bestRatio = r;
                    }
                    if (bestRatio < 0.62) {
                        for (const ct of extraTokens) {
                            const r = fuzzyTokenSimilarity(w, ct);
                            if (r > bestRatio) bestRatio = r;
                        }
                    }
                    if (bestRatio >= 0.62) {
                        bestScore = bestRatio * 20;
                    }
                }
                if (bestScore > 0) {
                    matchedTokens += 1;
                    if (isExact) exactTokens += 1;
                    totalScore += bestScore;
                }
            }
            if (matchedTokens > 0) {
                const phraseBonus = titleL.includes(query) ? 50 : ((subjectL.includes(query) || authorL.includes(query)) ? 30 : 0);
                scored.push({ item, matchedTokens, exactTokens, phraseBonus, totalScore });
            }
        }
        scored.sort((a, b) =>
            (b.matchedTokens - a.matchedTokens) ||
            (b.exactTokens - a.exactTokens) ||
            (b.phraseBonus - a.phraseBonus) ||
            (b.totalScore - a.totalScore) ||
            (new Date(b.item.created_at || 0) - new Date(a.item.created_at || 0))
        );
        items = scored.map(s => s.item);
    }

    if (sort === 'cheapest') {
        items.sort((a, b) => parseFloat(a.price) - parseFloat(b.price));
    } else if (sort === 'expensive') {
        items.sort((a, b) => parseFloat(b.price) - parseFloat(a.price));
    } else if (sort === 'rating') {
        items.sort((a, b) => parseFloat(b.seller_rating || 0) - parseFloat(a.seller_rating || 0));
    }
    return items;
}
window.jsFuzzyFilterAndRankListings = jsFuzzyFilterAndRankListings;

async function applyFilters(isImmediate = false) {
    const reqSeq = (window._applyFiltersSeq = (window._applyFiltersSeq || 0) + 1);
    const searchInput = document.getElementById('search-input');
    const q = (searchInput?.value || '').trim();
    const clearBtn = document.getElementById('search-clear-input-btn');
    if (clearBtn) {
        if (q.length > 0) clearBtn.classList.remove('hidden');
        else clearBtn.classList.add('hidden');
    }

    const cat = document.getElementById('filter-category')?.value || 'All';
    const city = document.getElementById('filter-city')?.value || 'All';
    const cond = document.getElementById('filter-condition')?.value || 'All';
    const board = document.getElementById('filter-board')?.value || 'All';
    const gradeClass = document.getElementById('filter-class')?.value || 'All';
    const sort = document.getElementById('filter-sort')?.value || 'newest';

    const hasFilter = Boolean(q || cat !== 'All' || (city !== 'All' && city !== 'all') || cond !== 'All' || board !== 'All' || gradeClass !== 'All');

    const searchSection = document.getElementById('search-results-section');
    const searchGrid = document.getElementById('search-results-grid');
    const searchTitle = document.getElementById('search-results-title');
    const searchSubtitle = document.getElementById('search-results-subtitle');
    const feedTitle = document.getElementById('listings-feed-title');

    // If on another tab, switch to home tab so results are visible
    if (hasFilter && typeof STATE !== 'undefined' && STATE.activeTab !== 'home' && typeof switchTab === 'function') {
        switchTab('home');
    }

    const url = `/api/listings/?search=${encodeURIComponent(q)}&category=${encodeURIComponent(cat)}&city=${encodeURIComponent(city)}&condition=${encodeURIComponent(cond)}&board=${encodeURIComponent(board)}&grade_class=${encodeURIComponent(gradeClass)}&sort=${encodeURIComponent(sort)}`;

    let data = null;
    try {
        const res = await fetch(url);
        if (reqSeq !== window._applyFiltersSeq) return;
        if (res.ok) {
            data = await res.json();
        }
    } catch (e) {
        console.warn("Search API failed, using JS fuzzy fallback:", e);
    }

    if (reqSeq !== window._applyFiltersSeq) return;

    // JS fuzzy fallback if backend returned empty for a query or network failed
    if ((!Array.isArray(data) || (q && data.length === 0)) && Array.isArray(STATE.allListings) && STATE.allListings.length > 0) {
        const localFallback = jsFuzzyFilterAndRankListings(STATE.allListings, q, {
            category: cat, city, condition: cond, board, gradeClass, sort
        });
        if (!Array.isArray(data) || localFallback.length > 0) {
            data = localFallback;
        }
    }
    if (!Array.isArray(data)) data = [];

    try {
        STATE.listings = data;

        if (hasFilter) {
            // Display top search results section
            if (searchSection) {
                searchSection.classList.remove('hidden');
                searchSection.style.removeProperty('display');
            }

            // Hide default shelves so search results are prominent and uncluttered
            document.querySelectorAll('.shelf-section').forEach(sec => sec.classList.add('hidden'));

            if (searchTitle) {
                if (q) {
                    searchTitle.innerHTML = `<i class="fa-solid fa-magnifying-glass text-blue-600"></i> <span>Showing ${data.length} ${data.length === 1 ? 'book' : 'books'} for "${escapeSearchHtml(q)}"</span>`;
                } else {
                    searchTitle.innerHTML = `<i class="fa-solid fa-filter text-blue-600"></i> <span>Filtered Results (${data.length} ${data.length === 1 ? 'book' : 'books'} found)</span>`;
                }
            }

            if (searchSubtitle) {
                if (data.length > 0) {
                    searchSubtitle.textContent = `Matching books across title, subject, grade/class, board, author & city`;
                } else {
                    searchSubtitle.textContent = `No exact matches found. Try another keyword or clear search.`;
                }
            }

            if (searchGrid) {
                if (data.length > 0) {
                    searchGrid.innerHTML = data.map(item => createBookCardHtml(item)).join('');
                } else {
                    searchGrid.innerHTML = `
                        <div class="col-span-full p-8 sm:p-12 text-center bg-white rounded-2xl border border-dashed border-slate-300">
                            <div class="w-14 h-14 mx-auto mb-3 rounded-2xl bg-slate-100 flex items-center justify-center text-slate-400 text-2xl">
                                <i class="fa-solid fa-book-open"></i>
                            </div>
                            <h4 class="text-base font-extrabold text-slate-800 mb-1">No books found for "${escapeSearchHtml(q || 'your filters')}"</h4>
                            <p class="text-xs text-slate-500 mb-4 max-w-md mx-auto">Try checking your spelling, using broader keywords (e.g. "English", "9th", "FSc", "Medical"), or clearing filters.</p>
                            <div class="flex items-center justify-center gap-2">
                                <button type="button" onclick="clearSearchAndFilters()" class="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95">
                                    ✕ Clear Search & Show All Shelves
                                </button>
                            </div>
                        </div>
                    `;
                }
            }

            // Smoothly auto-scroll to search results section
            if (searchSection && (isImmediate || q.length >= 2)) {
                searchSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        } else {
            // When no filter or search query is active, restore default shelves
            if (searchSection) {
                searchSection.classList.add('hidden');
                searchSection.style.setProperty('display', 'none', 'important');
                if (searchGrid) searchGrid.innerHTML = '';
            }
            const hasFreeBooks = (STATE.allListings && STATE.allListings.length ? STATE.allListings : data || []).some(
                item => Boolean(item.is_free || parseFloat(item.price) === 0)
            );
            document.querySelectorAll('.shelf-section').forEach(sec => {
                if (sec.id === 'free-books-section' && !hasFreeBooks) {
                    sec.classList.add('hidden');
                    sec.style.display = 'none';
                } else {
                    sec.classList.remove('hidden');
                    sec.style.removeProperty('display');
                }
            });
        }

        if (feedTitle) {
            feedTitle.innerHTML = hasFilter 
                ? `<i class="fa-solid fa-filter text-blue-600"></i> Filtered Results (${data.length} found)`
                : `<i class="fa-solid fa-layer-group text-blue-600"></i> All Available Book Offers`;
        }
        renderListings(data);
    } catch (e) {
        console.error(e);
    }
}
window.applyFilters = applyFilters;

function clearSearchAndFilters() {
    const searchInput = document.getElementById('search-input');
    if (searchInput) searchInput.value = '';

    const clearBtn = document.getElementById('search-clear-input-btn');
    if (clearBtn) clearBtn.classList.add('hidden');

    if (document.getElementById('filter-category')) document.getElementById('filter-category').value = 'All';
    if (document.getElementById('filter-city')) document.getElementById('filter-city').value = 'All';
    if (document.getElementById('filter-condition')) document.getElementById('filter-condition').value = 'All';
    if (document.getElementById('filter-board')) document.getElementById('filter-board').value = 'All';
    if (document.getElementById('filter-class')) document.getElementById('filter-class').value = 'All';
    if (document.getElementById('filter-sort')) document.getElementById('filter-sort').value = 'newest';

    const searchSection = document.getElementById('search-results-section');
    if (searchSection) {
        searchSection.classList.add('hidden');
        searchSection.style.setProperty('display', 'none', 'important');
        const grid = document.getElementById('search-results-grid');
        if (grid) grid.innerHTML = '';
    }

    // Restore all default shelves cleanly (keeping free section hidden if 0 free books)
    const hasFreeBooks = (STATE.allListings && STATE.allListings.length ? STATE.allListings : STATE.listings || []).some(
        item => Boolean(item.is_free || parseFloat(item.price) === 0)
    );
    document.querySelectorAll('.shelf-section').forEach(sec => {
        if (sec.id === 'free-books-section' && !hasFreeBooks) {
            sec.classList.add('hidden');
            sec.style.display = 'none';
        } else {
            sec.classList.remove('hidden');
            sec.style.removeProperty('display');
        }
    });

    // Reset shelf pills to "All Books" active state if present
    setActiveShelfPill('all');

    applyFilters(false);
}
window.clearSearchAndFilters = clearSearchAndFilters;
window.resetFilters = clearSearchAndFilters;

function resetFilters() {
    clearSearchAndFilters();
}

function debounce(func, delay) {
    let timeout;
    return function (...args) {
        clearTimeout(timeout);
        timeout = setTimeout(() => func.apply(this, args), delay);
    };
}

// ==========================================
// REPORTS & COMPLAINTS (Safety & Trust)
// ==========================================
function openReportModal(listingId, defaultReportType = 'fraud_scam') {
    if (!STATE.currentUser) {
        openAuthModal('login');
        return;
    }
    const listing = (STATE.allListings && STATE.allListings.find(l => l.id === listingId))
                 || (STATE.listings && STATE.listings.find(l => l.id === listingId))
                 || (STATE.aiRecommendations && STATE.aiRecommendations.find(l => l.id === listingId));
    if (!listing) return;
    document.getElementById('report-listing-id').value = listing.id;
    const typeSelect = document.getElementById('report-type-select');
    if (typeSelect && defaultReportType) {
        typeSelect.value = defaultReportType;
    }
    const titleStr = listing.book ? listing.book.title : (listing.title || 'Book Listing');
    document.getElementById('report-target-title').textContent = `Reporting: "${titleStr}" (Seller: ${listing.seller_name})`;
    document.getElementById('report-description-text').value = '';
    document.getElementById('report-issue-modal').classList.remove('hidden');
}

function closeReportModal() {
    const modal = document.getElementById('report-issue-modal');
    if (modal) modal.classList.add('hidden');
}
window.closeReportModal = closeReportModal;

async function submitReportForm(e) {
    e.preventDefault();
    const listingId = document.getElementById('report-listing-id').value;
    const reportType = document.getElementById('report-type-select').value;
    const desc = document.getElementById('report-description-text').value.trim();
    const btn = document.getElementById('report-submit-btn');

    if (!desc) {
        alert("Please enter a description for the report.");
        return;
    }

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1"></i> Submitting...`;
    }

    try {
        const res = await fetch('/api/reports/submit/', {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
                listing_id: listingId,
                report_type: reportType,
                description: desc
            })
        });
        const data = await res.json();
        if (btn) {
            btn.disabled = false;
            btn.textContent = 'Submit Report';
        }
        if (res.ok) {
            alert(data.message || "Report submitted successfully.");
            closeReportModal();
        } else {
            alert(data.error || "Failed to submit report.");
        }
    } catch (err) {
        if (btn) {
            btn.disabled = false;
            btn.textContent = 'Submit Report';
        }
        alert("Network error submitting report.");
    }
}

// =====================================================================
// FEATURE 1: AI BOOK RECOMMENDATION SYSTEM (GET /api/recommendations/)
// =====================================================================
async function loadAiRecommendations() {
    const container = document.getElementById('ai-recommendations-container');
    const section = document.getElementById('ai-recommendations-section');
    const subtitleEl = document.getElementById('ai-rec-subtitle');
    if (!container) return;

    try {
        const userId = STATE.currentUser ? STATE.currentUser.id : '';
        const profile = STATE.readerProfile || {
            name: STATE.currentUser ? STATE.currentUser.full_name : 'You',
            age_group: 'teens',
            city: STATE.currentUser ? STATE.currentUser.city : 'Lahore',
            interests: ['free_only', 'ptb_textbooks']
        };

        const params = new URLSearchParams();
        if (userId) params.set('user_id', userId);
        if (profile.age_group) params.set('age_group', profile.age_group);
        if (profile.city) params.set('city', profile.city);
        if (profile.interests && profile.interests.length) params.set('interests', profile.interests.join(','));

        const res = await fetch(`/api/recommendations/?${params.toString()}`);
        if (!res.ok) throw new Error("Failed to load recommendations");
        const data = await res.json();

        if (!data.success || !data.recommendations || data.recommendations.length === 0) {
            if (section) section.classList.add('hidden');
            return;
        }

        STATE.aiRecommendations = data.recommendations;

        if (section) section.classList.remove('hidden');

        if (subtitleEl) {
            const pName = profile.name || (STATE.currentUser ? STATE.currentUser.full_name : 'You');
            const ageLabel = AGE_GROUP_LABELS[profile.age_group] || data.age_group_label || 'Student (13–19)';
            subtitleEl.textContent = `Personalized for ${pName} (${ageLabel} • ${profile.city}) — Free donations prioritized on top`;
        }

        container.innerHTML = data.recommendations.slice(0, 4).map(item => createBookCardHtml(item)).join('');
    } catch (e) {
        console.warn("AI Recommendations load error:", e);
        if (section) section.classList.add('hidden');
    }
}

// =====================================================================
// FEATURE 2: AI SMART PRICE ADVISOR
// =====================================================================
let CURRENT_AI_SUGGESTED_PRICE = 680;

function setupAiPriceAdvisor() {
    const titleInput = document.getElementById('sell-title-input');
    const conditionSelect = document.getElementById('sell-condition-select');
    const categorySelect = document.getElementById('sell-category-select');
    const originalPriceInput = document.getElementById('sell-original-price-input');
    const freeToggle = document.getElementById('sell-is-free-toggle');

    const updateHandler = () => updateAiPriceAdvisor();

    if (titleInput) titleInput.addEventListener('input', updateHandler);
    if (conditionSelect) conditionSelect.addEventListener('change', updateHandler);
    if (categorySelect) categorySelect.addEventListener('change', updateHandler);
    if (originalPriceInput) originalPriceInput.addEventListener('input', updateHandler);
    if (freeToggle) freeToggle.addEventListener('change', updateHandler);

    // Initial calculation
    updateAiPriceAdvisor();
}

function updateAiPriceAdvisor() {
    const isFree = document.getElementById('sell-is-free-toggle')?.checked || false;
    const titleInput = document.getElementById('sell-title-input');
    const conditionSelect = document.getElementById('sell-condition-select');
    const categorySelect = document.getElementById('sell-category-select');
    const originalPriceInput = document.getElementById('sell-original-price-input');
    const insightEl = document.getElementById('ai-price-insight');

    if (!conditionSelect || !insightEl) return;

    if (isFree) {
        CURRENT_AI_SUGGESTED_PRICE = 0;
        insightEl.innerHTML = `AI Advisor: <span class="font-bold text-emerald-300" id="ai-price-num">Rs. 0</span> (Free Community Giveaway — Promoted with #1 priority on homepage!)`;
        return;
    }

    const condition = conditionSelect.value || 'Good';
    const category = categorySelect ? categorySelect.value : '';
    const parsedMrp = originalPriceInput ? parseFloat(originalPriceInput.value) : NaN;
    const hasUserMrp = Number.isFinite(parsedMrp) && parsedMrp > 0;
    const title = titleInput ? titleInput.value.toLowerCase() : '';

    // Category retail benchmarks in PKR
    const benchmarks = {
        'Medical & MBBS': 3200,
        'Medical & MBBS / BDS': 3200,
        'Engineering & IT': 2100,
        'Software Engineering': 2200,
        'Computer Science & IT': 2000,
        'Electrical & Mechanical Eng.': 1800,
        'University / Higher Ed': 1800,
        'Law & Judiciary': 1600,
        'Business, Commerce & BBA': 1400,
        'CSS & Competitive Exams': 1200,
        'Punjab Board': 350,
        'Federal Board': 400,
        'Sindh & KPK': 380,
        'Punjab Textbooks (Primary to FSc)': 350,
        'Kids & Children': 350,
        'History': 700,
        'Fiction & Novels': 650,
        'Novels & Literature': 650,
        'Free Study PDFs': 0,
        'FSc / Matric / O & A Level': 550,
        'Islamic Studies': 700
    };

    let baseRetail = 1500;
    if (hasUserMrp) {
        baseRetail = parsedMrp;
    } else if (benchmarks[category]) {
        baseRetail = benchmarks[category];
    } else if (title.includes('physics') || title.includes('chemistry') || title.includes('biology')) {
        baseRetail = 550;
    } else if (title.includes('calculus') || title.includes('math')) {
        baseRetail = 850;
    } else if (title.includes('algorithm') || title.includes('operating system') || title.includes('software')) {
        baseRetail = 1800;
    }

    // Condition depreciation factor
    const factors = {
        'Brand New': 0.80,
        'Like New': 0.65,
        'Good': 0.50,
        'Fair': 0.35
    };

    const factor = factors[condition] || 0.50;
    let calculated = Math.round((baseRetail * factor) / 10) * 10;

    if (hasUserMrp) {
        // Sanity check: NEVER suggest a resale price higher than user's entered Original MRP
        const maxResaleCap = parsedMrp >= 20 ? Math.floor(parsedMrp * 0.85) : Math.floor(parsedMrp);
        if (calculated <= 0) {
            calculated = Math.max(1, Math.round(parsedMrp * factor));
        }
        calculated = Math.max(1, Math.min(calculated, Math.floor(parsedMrp), Math.max(1, maxResaleCap)));
    } else {
        calculated = Math.max(50, calculated);
    }

    CURRENT_AI_SUGGESTED_PRICE = calculated;

    const mrpNote = hasUserMrp ? ` — ${Math.round((calculated / parsedMrp) * 100)}% of Rs. ${Math.round(parsedMrp)} MRP` : '';
    insightEl.innerHTML = `AI Suggested Price: <span class="font-bold text-amber-300" id="ai-price-num">Rs. ${calculated}</span> (Optimal for fast sale in '${condition}' condition${mrpNote})`;
}

function applyAiSuggestedPrice() {
    const priceInput = document.getElementById('sell-price-input');
    const btn = document.getElementById('apply-ai-price-btn');
    if (!priceInput) return;

    priceInput.value = CURRENT_AI_SUGGESTED_PRICE;

    // Visual pulse feedback on input field
    priceInput.classList.add('ring-4', 'ring-emerald-400', 'bg-emerald-50');
    setTimeout(() => {
        priceInput.classList.remove('ring-4', 'ring-emerald-400', 'bg-emerald-50');
    }, 1200);

    // Button state update
    if (btn) {
        const originalHtml = btn.innerHTML;
        btn.innerHTML = `<i class="fa-solid fa-check text-xs"></i> <span>Applied Rs. ${CURRENT_AI_SUGGESTED_PRICE}!</span>`;
        btn.classList.add('from-emerald-600', 'to-teal-700');
        setTimeout(() => {
            btn.innerHTML = originalHtml;
            btn.classList.remove('from-emerald-600', 'to-teal-700');
        }, 1500);
    }
}

// =====================================================================
// FEATURE 3: STARTUP LOGIN & AI READER ONBOARDING MODAL
// =====================================================================
const AGE_GROUP_LABELS = {
    kids: 'Kids (5–12)',
    teens: 'Student (13–19)',
    young_adult: 'University (20–30)',
    general: 'General (31+)',
    all: 'All Readers'
};

function getSavedReaderProfile() {
    try {
        const raw = localStorage.getItem('bb_reader_profile');
        if (raw) return JSON.parse(raw);
    } catch (e) {
        console.warn("Could not parse saved reader profile:", e);
    }
    return null;
}

function initReaderProfile() {
    const saved = getSavedReaderProfile();
    const isSessionActive = sessionStorage.getItem('bookzy_session_active') || getStoredAuthToken();

    if (saved) {
        STATE.readerProfile = saved;
        updateReaderHeaderUI();
    } else {
        STATE.readerProfile = {
            name: 'You',
            age_group: 'teens',
            city: 'Lahore',
            interests: ['free_only', 'ptb_textbooks']
        };
        updateReaderHeaderUI();
    }
}

function updateReaderHeaderUI() {
    const profile = STATE.readerProfile || { name: 'Reader', age_group: 'teens', city: 'Lahore' };
    const ageLabel = AGE_GROUP_LABELS[profile.age_group] || 'Student (13–19)';

    const topName = document.getElementById('top-user-display-name');
    const topAge = document.getElementById('top-user-age-badge');
    const topCity = document.getElementById('top-user-city-display');
    const topWallet = document.getElementById('top-user-wallet-display');
    const mobileAge = document.getElementById('mobile-user-age-badge');

    if (topName) topName.textContent = profile.name || (STATE.currentUser ? STATE.currentUser.full_name : 'Reader');
    if (topAge) topAge.textContent = ageLabel;
    if (mobileAge) mobileAge.textContent = ageLabel;
    if (topCity) topCity.textContent = profile.city || (STATE.currentUser ? STATE.currentUser.city : 'Lahore');
    if (topWallet && STATE.currentUser) {
        const val = parseFloat(STATE.currentUser.wallet_balance ?? 0);
        topWallet.textContent = `Rs. ${Number.isNaN(val) ? '0' : val.toFixed(0)}`;
    }
}

function switchOnboardTab(tabName) {
    const tabReader = document.getElementById('onboard-tab-reader');
    const tabExisting = document.getElementById('onboard-tab-existing');
    const viewReader = document.getElementById('onboard-view-reader');
    const viewExisting = document.getElementById('onboard-view-existing');

    [tabReader, tabExisting].forEach(t => {
        if (!t) return;
        t.className = 'flex-1 py-1.5 px-2 rounded-lg text-slate-600 hover:text-slate-900 text-center transition-all';
    });
    [viewReader, viewExisting].forEach(v => {
        if (!v) return;
        v.classList.add('hidden');
    });

    if (tabName === 'existing') {
        if (tabExisting) tabExisting.className = 'flex-1 py-1.5 px-2 rounded-lg bg-white text-blue-700 shadow-xs text-center transition-all font-bold';
        if (viewExisting) viewExisting.classList.remove('hidden');
    } else {
        if (tabReader) tabReader.className = 'flex-1 py-1.5 px-2 rounded-lg bg-white text-blue-700 shadow-xs text-center transition-all font-bold';
        if (viewReader) viewReader.classList.remove('hidden');
    }
}

function openReaderOnboardingModal(options = {}) {
    const modal = document.getElementById('reader-onboarding-modal');
    if (!modal) return;

    const isStartup = Boolean(options.isStartup);
    modal.dataset.isStartup = isStartup ? 'true' : 'false';

    const closeBtn = document.getElementById('onboard-close-btn');
    if (closeBtn) {
        if (isStartup) {
            closeBtn.classList.add('hidden');
        } else {
            closeBtn.classList.remove('hidden');
        }
    }

    switchOnboardTab('reader');

    const profile = STATE.readerProfile || {
        name: STATE.currentUser ? STATE.currentUser.full_name : 'Reader',
        age_group: 'teens',
        city: STATE.currentUser ? STATE.currentUser.city : 'Lahore',
        interests: ['free_only', 'ptb_textbooks']
    };

    const nameInput = document.getElementById('onboard-name-input');
    const phoneInput = document.getElementById('onboard-phone-input');
    const citySelect = document.getElementById('onboard-city-select');
    const ageHidden = document.getElementById('onboard-age-group-value');

    if (nameInput) nameInput.value = (STATE.currentUser ? STATE.currentUser.full_name : profile.name) || 'Reader';
    if (phoneInput) phoneInput.value = (STATE.currentUser ? STATE.currentUser.phone_number : profile.phone_or_email) || '';
    if (citySelect && profile.city) citySelect.value = profile.city;
    if (ageHidden) ageHidden.value = profile.age_group || 'teens';

    // Select the age card
    const targetAge = profile.age_group || 'teens';
    document.querySelectorAll('#onboard-age-group-cards .onboard-age-card').forEach(card => {
        if (card.getAttribute('data-age') === targetAge) {
            selectOnboardAgeGroup(targetAge, card);
        }
    });

    // Toggle interest chips
    const interests = profile.interests || ['free_only', 'ptb_textbooks'];
    document.querySelectorAll('#onboard-interest-chips .interest-chip').forEach(chip => {
        const key = chip.getAttribute('data-interest');
        if (interests.includes(key)) {
            chip.classList.add('active', 'border-2', 'border-blue-600', 'bg-blue-50', 'text-blue-800');
            chip.classList.remove('border-slate-300', 'bg-white', 'text-slate-700');
        } else {
            chip.classList.remove('active', 'border-2', 'border-blue-600', 'bg-blue-50', 'text-blue-800', 'border-emerald-500', 'bg-emerald-50', 'text-emerald-800');
            chip.classList.add('border-slate-300', 'bg-white', 'text-slate-700');
        }
    });

    modal.classList.remove('hidden');
}

function closeReaderOnboardingModal(force = false) {
    sessionStorage.setItem('bookzy_session_active', 'true');
    const modal = document.getElementById('reader-onboarding-modal');
    if (modal) modal.classList.add('hidden');
}
window.closeReaderOnboardingModal = closeReaderOnboardingModal;

function selectOnboardAgeGroup(ageKey, cardEl) {
    document.querySelectorAll('#onboard-age-group-cards .onboard-age-card').forEach(c => {
        c.classList.remove('active', 'border-blue-600', 'bg-blue-50/50');
        c.classList.add('border-slate-200');
    });
    if (cardEl) {
        cardEl.classList.add('active', 'border-blue-600', 'bg-blue-50/50');
        cardEl.classList.remove('border-slate-200');
    }
    const hiddenInput = document.getElementById('onboard-age-group-value');
    if (hiddenInput) hiddenInput.value = ageKey;
    const label = document.getElementById('onboard-age-selected-label');
    if (label) {
        label.textContent = AGE_GROUP_LABELS[ageKey] || ageKey;
    }
}

function toggleOnboardInterest(interestKey, chipEl) {
    if (!chipEl) return;
    chipEl.classList.toggle('active');
    if (chipEl.classList.contains('active')) {
        chipEl.classList.add('border-2', 'border-blue-600', 'bg-blue-50', 'text-blue-800');
        chipEl.classList.remove('border-slate-300', 'bg-white', 'text-slate-700');
    } else {
        chipEl.classList.remove('active', 'border-2', 'border-blue-600', 'bg-blue-50', 'text-blue-800', 'border-emerald-500', 'bg-emerald-50', 'text-emerald-800');
        chipEl.classList.add('border-slate-300', 'bg-white', 'text-slate-700');
    }
}

async function handleReaderOnboardingSubmit(e) {
    e.preventDefault();
    const nameVal = document.getElementById('onboard-name-input')?.value.trim();
    const name = (nameVal && nameVal !== 'Reader') ? nameVal : (STATE.currentUser ? STATE.currentUser.full_name : 'Reader');
    const phoneOrEmail = document.getElementById('onboard-phone-input')?.value.trim() || (STATE.currentUser ? STATE.currentUser.phone_number : '');
    const ageGroup = document.getElementById('onboard-age-group-value')?.value || 'teens';
    const city = document.getElementById('onboard-city-select')?.value || 'Lahore';

    const selectedInterests = [];
    document.querySelectorAll('#onboard-interest-chips .interest-chip.active').forEach(chip => {
        const k = chip.getAttribute('data-interest');
        if (k) selectedInterests.push(k);
    });

    const profile = {
        name,
        phone_or_email: phoneOrEmail,
        age_group: ageGroup,
        city,
        interests: selectedInterests
    };

    STATE.readerProfile = profile;
    sessionStorage.setItem('bookzy_session_active', 'true');
    localStorage.setItem('bb_reader_profile', JSON.stringify(profile));
    localStorage.setItem('bb_reader_onboarded_dismissed', 'true');

    updateReaderHeaderUI();

    // Sync preferences to backend if user profile exists
    try {
        await fetch('/api/user/preferences/', {
            method: 'POST',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
                user_id: STATE.currentUser ? STATE.currentUser.id : '',
                full_name: name,
                age_group: ageGroup,
                city: city,
                interests: selectedInterests
            })
        });
    } catch (err) {
        console.warn("Preferences backend sync notice:", err);
    }

    closeReaderOnboardingModal(true);

    // Immediately show personalized feed
    await loadAiRecommendations();
}

async function handleOnboardExistingLogin(e) {
    e.preventDefault();
    const ident = document.getElementById('onboard-existing-ident')?.value.trim();
    const pass = document.getElementById('onboard-existing-pass')?.value;
    const errBanner = document.getElementById('onboard-existing-err');
    if (errBanner) errBanner.classList.add('hidden');

    try {
        const csrfToken = getCookie('csrftoken');
        const headers = { 'Content-Type': 'application/json' };
        if (csrfToken) headers['X-CSRFToken'] = csrfToken;

        const normIdent = normalizePkPhone(ident);
        const cleanIdent = (normIdent && normIdent.length === 11 && normIdent.startsWith('03')) ? normIdent : ident;
        const recoveryHints = getRecoveryHintsForIdentifier(cleanIdent || ident);

        const res = await fetch('/api/auth/login/', {
            method: 'POST',
            credentials: 'same-origin',
            headers: headers,
            body: JSON.stringify({
                phone_or_username: cleanIdent,
                raw_identifier: ident,
                password: pass,
                full_name: recoveryHints.full_name || '',
                city: recoveryHints.city || '',
                recovery_hint: Boolean(recoveryHints.full_name || recoveryHints.city)
            })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
            const token = data.token || (data.profile && data.profile.token);
            const userId = data.id || (data.profile && data.profile.id);
            const userObj = data.profile || {
                id: userId,
                full_name: data.full_name || recoveryHints.full_name || ident,
                phone_number: data.phone || '',
                city: data.city || recoveryHints.city || 'Islamabad',
                wallet_balance: data.wallet_balance || '0.00'
            };
            savePersistentAuth(userObj, token);
            STATE.currentUser = userObj;
            if (data.is_staff) {
                localStorage.setItem('bookbazaar_admin_token', data.token);
            }
            closeReaderOnboardingModal(true);
            location.reload();
        } else {
            if (errBanner) {
                errBanner.textContent = data.error || "Login failed. Check your credentials.";
                errBanner.classList.remove('hidden');
            } else {
                alert(data.error || "Login failed");
            }
        }
    } catch (err) {
        if (errBanner) {
            errBanner.textContent = "Network error during login. Please try again.";
            errBanner.classList.remove('hidden');
        }
    }
}

function skipReaderOnboarding() {
    closeReaderOnboardingModal();
}

// =========================================================================
// Compliance & Legal Policy Modals (Google AdSense & Merchant Approval)
// =========================================================================
const COMPLIANCE_CONTENT = {
    about: {
        title: "About Bookzy AI",
        fullPage: "/about/",
        html: `
            <div class="space-y-3">
                <div class="p-3 bg-blue-50/70 border border-blue-200/60 rounded-2xl flex items-center gap-3">
                    <div class="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center font-bold text-lg shrink-0">BZ</div>
                    <div>
                        <h4 class="font-extrabold text-slate-900 text-sm">Verified Student Marketplace</h4>
                        <p class="text-[11px] text-slate-600">Built for Pakistani School, College &amp; University Students — Start with 2 Free Contact Unlocks.</p>
                    </div>
                </div>
                <div>
                    <h5 class="font-extrabold text-slate-800 text-xs mb-1">Our Mission</h5>
                    <p class="text-slate-600">Bookzy AI is on a mission to democratize academic education across Pakistan by eliminating textbook wastage. We connect students and lifelong readers across Karachi, Lahore, Islamabad, Rawalpindi, Peshawar, Multan, and every corner of Pakistan to discover high-quality used textbooks at 50% to 80% below retail prices, alongside 100% free peer donations.</p>
                </div>
                <div>
                    <h5 class="font-extrabold text-slate-800 text-xs mb-1">AI-Powered Reader Matching</h5>
                    <p class="text-slate-600">Our smart AI algorithms recommend personalized book feeds matching your age group, academic degree (Matric, FSc, O/A Levels, University, MDCAT, MBBS), and neighborhood campus or city.</p>
                </div>
            </div>
        `
    },
    privacy: {
        title: "Privacy Policy",
        fullPage: "/privacy-policy/",
        html: `
            <div class="space-y-3">
                <div class="p-3 bg-indigo-50/70 border border-indigo-200/60 rounded-2xl">
                    <h4 class="font-extrabold text-slate-900 text-xs flex items-center gap-1.5 mb-1">
                        <i class="fa-solid fa-user-shield text-indigo-600"></i> Data Protection & Privacy Commitment
                    </h4>
                    <p class="text-[11px] text-slate-600">We respect and protect student privacy in our Verified Student Marketplace. Your personal contact details are never sold to third parties.</p>
                </div>
                <div>
                    <h5 class="font-extrabold text-slate-800 text-xs mb-1">Phone Number & Contact Privacy</h5>
                    <p class="text-slate-600">Direct mobile and WhatsApp numbers are hidden by default from public view and internet crawlers. Contact information is only revealed through authenticated, rate-limited contact unlocks.</p>
                </div>
                <div>
                    <h5 class="font-extrabold text-slate-800 text-xs mb-1">Cookies & Google AdSense Advertising</h5>
                    <p class="text-slate-600">Bookzy AI uses local cookies and web storage to maintain your secure session. Third-party advertising vendors, including Google, may use cookies (such as the DoubleClick cookie) to serve relevant student-interest ads based on prior visits to our site or other websites. Users may opt out of personalized advertising by visiting Google Ads Settings.</p>
                </div>
            </div>
        `
    },
    terms: {
        title: "Terms & Conditions",
        fullPage: "/terms/",
        html: `
            <div class="space-y-3">
                <div class="p-3 bg-slate-50 border border-slate-200 rounded-2xl">
                    <h4 class="font-extrabold text-slate-900 text-xs flex items-center gap-1.5 mb-1">
                        <i class="fa-solid fa-scale-balanced text-blue-600"></i> Marketplace Rules & Guidelines
                    </h4>
                    <p class="text-[11px] text-slate-600">By using Bookzy AI (bookzyai.pk), you agree to our community standards and exchange rules.</p>
                </div>
                <div>
                    <h5 class="font-extrabold text-slate-800 text-xs mb-1">2 Free Unlocks & Security Deposit</h5>
                    <p class="text-slate-600">Every newly registered student account receives <strong>2 Free Contact Unlocks</strong>. Subsequent unlocks require a Rs. 50 refundable security fee to prevent WhatsApp spam and ensure serious buyer interest.</p>
                </div>
                <div>
                    <h5 class="font-extrabold text-slate-800 text-xs mb-1">Community Safety & Deal Closing</h5>
                    <p class="text-slate-600">Buyers and sellers communicate directly via WhatsApp and meet in safe, public places (university libraries, campus gates, or reputable courier services). Deals are closed in-app with verified 1–5 star ratings.</p>
                </div>
            </div>
        `
    },
    refund: {
        title: "100% Refund Policy",
        fullPage: "/refund-policy/",
        html: `
            <div class="space-y-3">
                <div class="p-3 bg-emerald-50/70 border border-emerald-200/60 rounded-2xl">
                    <h4 class="font-extrabold text-slate-900 text-xs flex items-center gap-1.5 mb-1">
                        <i class="fa-solid fa-shield-halved text-emerald-600"></i> 100% Instant Refund Guarantee
                    </h4>
                    <p class="text-[11px] text-slate-600">If a seller does not reply, the book is already sold, or no deal is finalized, you can claim a 100% instant wallet credit refund.</p>
                </div>
                <div>
                    <h5 class="font-extrabold text-slate-800 text-xs mb-1">How Refunds Work</h5>
                    <p class="text-slate-600">Simply go to <strong>My Deals & Unlocks</strong> and click <strong>"❌ No Deal (Claim Refund)"</strong>. Your Rs. 50 unlock fee will immediately return to your active wallet balance without any deduction.</p>
                </div>
                <div>
                    <h5 class="font-extrabold text-slate-800 text-xs mb-1">Zero Financial Risk</h5>
                    <p class="text-slate-600">We never hold your fee if a transaction does not succeed. Your wallet balance can be used for any future book unlock on the marketplace.</p>
                </div>
            </div>
        `
    },
    contact: {
        title: "Contact Us",
        fullPage: "/contact/",
        html: `
            <div class="space-y-3">
                <div class="p-3 bg-blue-50/70 border border-blue-200/60 rounded-2xl">
                    <h4 class="font-extrabold text-slate-900 text-xs flex items-center gap-1.5 mb-1">
                        <i class="fa-solid fa-headset text-blue-600"></i> Official Support & Inquiries
                    </h4>
                    <p class="text-[11px] text-slate-600">We are here to assist Pakistani students, teachers, institutions, and merchant partners.</p>
                </div>
                <div class="space-y-2.5 text-xs">
                    <div class="flex items-start gap-2.5">
                        <i class="fa-solid fa-envelope text-blue-600 w-4 mt-0.5"></i>
                        <span><strong>Official Support &amp; Copyright/DMCA Email:</strong> <a href="mailto:support@bookzyai.pk" class="text-blue-700 font-bold hover:underline">support@bookzyai.pk</a></span>
                    </div>
                    <div class="flex items-start gap-2.5">
                        <i class="fa-solid fa-location-dot text-rose-600 w-4 mt-0.5"></i>
                        <span><strong>Campus / City Location:</strong> Software Engineering Bahawalpur, Pakistan</span>
                    </div>
                    <div class="flex items-start gap-2.5">
                        <i class="fa-solid fa-clock text-amber-600 w-4 mt-0.5"></i>
                        <span><strong>Response Time:</strong> Within 24 hours</span>
                    </div>
                </div>
            </div>
        `
    }
};

function openComplianceModal(slug, e) {
    if (e && e.preventDefault) e.preventDefault();
    const modal = document.getElementById('compliance-modal');
    if (!modal) return;
    switchComplianceTab(slug || 'about');
    modal.classList.remove('hidden');
}
window.openComplianceModal = openComplianceModal;

function closeComplianceModal() {
    const modal = document.getElementById('compliance-modal');
    if (modal) modal.classList.add('hidden');
}
window.closeComplianceModal = closeComplianceModal;

function switchComplianceTab(slug) {
    const data = COMPLIANCE_CONTENT[slug] || COMPLIANCE_CONTENT.about;
    const titleEl = document.getElementById('compliance-modal-title');
    const contentEl = document.getElementById('compliance-modal-content');
    const linkEl = document.getElementById('compliance-fullpage-link');

    if (titleEl) titleEl.textContent = data.title;
    if (contentEl) contentEl.innerHTML = data.html;
    if (linkEl) {
        linkEl.href = data.fullPage;
        linkEl.innerHTML = `<span>View Full ${data.title} Page</span> <i class="fa-solid fa-arrow-up-right-from-square text-[10px]"></i>`;
    }

    ['about', 'privacy', 'terms', 'refund', 'contact'].forEach(s => {
        const btn = document.getElementById(`comp-tab-${s}`);
        if (!btn) return;
        if (s === slug) {
            btn.className = 'px-3 py-1.5 rounded-xl bg-blue-50 text-blue-700 border border-blue-200 whitespace-nowrap transition-all font-bold';
        } else {
            btn.className = 'px-3 py-1.5 rounded-xl hover:bg-slate-100 border border-transparent whitespace-nowrap transition-all text-slate-600';
        }
    });
}
window.switchComplianceTab = switchComplianceTab;
