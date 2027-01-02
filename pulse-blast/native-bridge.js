/**
 * PULSE BLAST — Production Native Monetization & Haptics Bridge
 * Supports:
 *   - @capacitor-community/admob (Rewarded Video + Frequency-Capped Interstitial)
 *   - @revenuecat/purchases-capacitor (Remove Ads IAP + Apple 3.1.1 Restore Purchases)
 *   - @capacitor/haptics (Native iOS Taptic Engine / Android Haptics)
 *   - Safe Web/PWA fallback when running in Safari / Chrome
 */
(function () {
  'use strict';

  const CONFIG = {
    // Flip to false after replacing the AdMob test IDs below with your real AdMob Unit IDs
    isTesting: true,
    admob: {
      android: {
        rewardedId: 'ca-app-pub-3940256099942544/5224354917',
        interstitialId: 'ca-app-pub-3940256099942544/1033173712',
      },
      ios: {
        rewardedId: 'ca-app-pub-3940256099942544/1712485313',
        interstitialId: 'ca-app-pub-3940256099942544/4411468910',
      },
    },
    revenueCat: {
      androidApiKey: 'goog_REPLACE_WITH_REVENUECAT_ANDROID_KEY',
      iosApiKey: 'appl_REPLACE_WITH_REVENUECAT_IOS_KEY',
      noAdsEntitlement: 'no_ads',
      noAdsProductId: 'pulse_blast_no_ads',
    },
    interstitialCooldownMs: 120000, // Minimum 2 min between forced interstitials
    postRewardGraceMs: 90000,       // Never show interstitial within 90s of a Rewarded Ad
    minRunsBeforeInterstitial: 2,   // Protect D1 retention on first 2 runs
  };

  const Cap = window.Capacitor;
  const isNative = !!(Cap && typeof Cap.isNativePlatform === 'function' && Cap.isNativePlatform());
  const platform = isNative ? Cap.getPlatform() : 'web';
  const Plugins = (Cap && Cap.Plugins) || {};
  const AdMob = Plugins.AdMob || null;
  const Purchases = Plugins.Purchases || null;
  const Haptics = Plugins.Haptics || null;
  const FirebaseAnalytics = Plugins.FirebaseAnalytics || null;

  let admobReady = false;
  let rewardedLoaded = false;
  let interstitialLoaded = false;
  let rcReady = false;

  const adIds = platform === 'ios' ? CONFIG.admob.ios : CONFIG.admob.android;

  async function initNativeSDKs() {
    if (!isNative) return;

    // 1. AdMob Init + Preload
    if (AdMob) {
      try {
        if (platform === 'ios' && AdMob.requestTrackingAuthorization) {
          await AdMob.requestTrackingAuthorization().catch(() => {});
        }
        await AdMob.initialize({ initializeForTesting: CONFIG.isTesting });
        admobReady = true;
        preloadRewarded();
        preloadInterstitial();
      } catch (err) {
        console.warn('[StoreBridge] AdMob init skipped:', err);
      }
    }

    // 2. RevenueCat Init
    if (Purchases) {
      const apiKey = platform === 'ios' ? CONFIG.revenueCat.iosApiKey : CONFIG.revenueCat.androidApiKey;
      if (apiKey && !apiKey.includes('REPLACE_WITH')) {
        try {
          await Purchases.configure({ apiKey });
          rcReady = true;
        } catch (err) {
          console.warn('[StoreBridge] RevenueCat init skipped:', err);
        }
      }
    }

    // 3. Upgrade navigator.vibrate on iOS/Android to Native Haptics
    if (Haptics && Haptics.impact) {
      try {
        navigator.vibrate = function (pattern) {
          const ms = Array.isArray(pattern) ? pattern[0] : pattern;
          const style = ms >= 24 ? 'HEAVY' : (ms >= 16 ? 'MEDIUM' : 'LIGHT');
          Haptics.impact({ style }).catch(() => {});
          return true;
        };
      } catch (_) {}
    }
  }

  async function preloadRewarded() {
    if (!admobReady || !AdMob) return;
    try {
      await AdMob.prepareRewardVideoAd({ adId: adIds.rewardedId, isTesting: CONFIG.isTesting });
      rewardedLoaded = true;
    } catch (_) {
      rewardedLoaded = false;
    }
  }

  async function preloadInterstitial() {
    if (!admobReady || !AdMob) return;
    try {
      await AdMob.prepareInterstitial({ adId: adIds.interstitialId, isTesting: CONFIG.isTesting });
      interstitialLoaded = true;
    } catch (_) {
      interstitialLoaded = false;
    }
  }

  window.StoreBridge = {
    lastInterstitialAt: 0,
    lastRewardedAt: 0,
    isNative,
    platform,

    async showRewardedAd(reason, onReward, onFail) {
      this.logEvent('ad_rewarded_request', { reason });
      if (!isNative || !admobReady || !AdMob) {
        // Web / PWA preview fallback
        this.lastRewardedAt = Date.now();
        try { onReward && onReward(); } catch (_) { onFail && onFail(); }
        return;
      }
      try {
        if (!rewardedLoaded) await preloadRewarded();
        const result = await AdMob.showRewardVideoAd();
        rewardedLoaded = false;
        preloadRewarded();
        if (result && (result.amount > 0 || result.type)) {
          this.lastRewardedAt = Date.now();
          this.logEvent('ad_rewarded_complete', { reason });
          onReward && onReward();
        } else {
          onFail && onFail();
        }
      } catch (err) {
        console.warn('[StoreBridge] Rewarded ad failed:', err);
        preloadRewarded();
        onFail && onFail();
      }
    },

    async showInterstitial(reason, onDone) {
      this.logEvent('ad_interstitial_show', { reason });
      if (!isNative || !admobReady || !AdMob) {
        try { onDone && onDone(); } catch (_) {}
        return;
      }
      try {
        if (!interstitialLoaded) await preloadInterstitial();
        await AdMob.showInterstitial();
        interstitialLoaded = false;
        preloadInterstitial();
      } catch (err) {
        console.warn('[StoreBridge] Interstitial skipped:', err);
        preloadInterstitial();
      }
      try { onDone && onDone(); } catch (_) {}
    },

    maybeShowInterstitial(reason, noAds, runsCompleted, onDone) {
      const now = Date.now();
      if (
        noAds ||
        runsCompleted < CONFIG.minRunsBeforeInterstitial ||
        (now - this.lastInterstitialAt < CONFIG.interstitialCooldownMs) ||
        (now - this.lastRewardedAt < CONFIG.postRewardGraceMs)
      ) {
        onDone && onDone();
        return;
      }
      this.lastInterstitialAt = now;
      this.showInterstitial(reason, onDone);
    },

    async purchaseRemoveAds(onSuccess, onFail) {
      this.logEvent('iap_noads_tap', {});
      if (!isNative || !rcReady || !Purchases) {
        // Web / PWA preview mode
        try { onSuccess && onSuccess(); } catch (_) { onFail && onFail(); }
        return;
      }
      try {
        const offerings = await Purchases.getOfferings();
        const pkg = offerings && offerings.current && offerings.current.availablePackages
          ? offerings.current.availablePackages.find(p => p.product.identifier === CONFIG.revenueCat.noAdsProductId) || offerings.current.availablePackages[0]
          : null;
        if (!pkg) { onFail && onFail(); return; }
        const { customerInfo } = await Purchases.purchasePackage({ aPackage: pkg });
        if (customerInfo && customerInfo.entitlements.active[CONFIG.revenueCat.noAdsEntitlement]) {
          this.logEvent('iap_noads_success', {});
          onSuccess && onSuccess();
        } else {
          onFail && onFail();
        }
      } catch (err) {
        console.warn('[StoreBridge] Purchase failed/canceled:', err);
        onFail && onFail();
      }
    },

    async restorePurchases(onRestored, onNone) {
      if (!isNative || !rcReady || !Purchases) {
        onNone && onNone();
        return;
      }
      try {
        const { customerInfo } = await Purchases.restorePurchases();
        if (customerInfo && customerInfo.entitlements.active[CONFIG.revenueCat.noAdsEntitlement]) {
          onRestored && onRestored();
        } else {
          onNone && onNone();
        }
      } catch (_) {
        onNone && onNone();
      }
    },

    onLevelComplete(level, stars) {
      this.logEvent('level_complete', { level, stars });
    },

    submitLeaderboard(score) {
      this.logEvent('classic_score_submit', { score });
    },

    logEvent(name, params) {
      if (FirebaseAnalytics && FirebaseAnalytics.logEvent) {
        FirebaseAnalytics.logEvent({ name, params: params || {} }).catch(() => {});
      }
    },
  };

  initNativeSDKs();
})();
