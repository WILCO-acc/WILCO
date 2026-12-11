// All fixed values for the tracker live here (spec Section 13).
// Think of this as the app's "rule book": change a number here and the whole app follows.

export const CONFIG = Object.freeze({
  currency: 'SGD',
  locale: 'en-SG',

  // Limits (spec Sections 3, 4, 11)
  maxAmountCents: 100_000_000, // S$1,000,000
  maxDescriptionLength: 120,
  maxCategoryLength: 40,

  kinds: ['expense', 'income'],

  categories: {
    // Housing = groceries and household items; Bills = utilities, mortgage and similar (user, 11 Dec 2026).
    expense: ['Housing', 'Food', 'Shopping', 'Transport', 'Bills', 'Fun', 'Other'],
    income: ['Salary', 'Side income', 'Other income'],
  },
  defaultCategory: { expense: 'Food', income: 'Salary' },

  // card ("Paid with"): stored id -> labels
  cards: [
    { id: 'uob-ladys-solitaire', label: 'UOB Lady’s Solitaire', chip: 'Lady’s Solitaire' },
    { id: 'uob-preferred-platinum', label: 'UOB Preferred Platinum Visa', chip: 'Preferred Platinum' },
    { id: 'uob-prvi', label: 'UOB PRVI Miles', chip: 'PRVI Miles' },
    { id: 'cash', label: 'Cash / bank transfer', chip: 'Cash / bank' },
    { id: 'other-card', label: 'Another card', chip: 'Another card' },
  ],

  // channel ("How did you pay?"), only meaningful for Preferred Platinum
  channelCard: 'uob-preferred-platinum',
  channels: [
    { id: 'mobile-contactless', label: 'Mobile contactless', chip: 'Mobile contactless' },
    { id: 'selected-online', label: 'Selected online', chip: 'Selected online' },
    { id: 'other', label: 'Other / physical card tap', chip: 'Other' },
  ],

  // UNI$ constants (spec Sections 8, 9, 13), read by js/uni.js.
  UNI: Object.freeze({
    BLOCK_CENTS: 500, BASE_PER_BLOCK: 1, BONUS_PER_BLOCK: 9,
    LADYS_CATEGORY_CAP: 1350, LADYS_TOTAL_CAP: 2700, LADYS_BONUS_CATEGORIES: ['Food', 'Shopping'],
    PREFERRED_CHANNEL_CAP: 1080, PREFERRED_TOTAL_CAP: 2160,
    PREFERRED_BONUS_CHANNELS: ['mobile-contactless', 'selected-online'],
    // Miles view (user asked 11 Dec 2026). UOB converts UNI$1 = 2 KrisFlyer miles.
    MILES_PER_UNI: 2,
    // PRVI local rate 1.4 miles per S$1 = UNI$0.7 per S$1, rounded down per purchase. Estimate only:
    // the tracker doesn't know if a purchase was overseas (2.4 mpd) or on Agoda / Expedia.
    PRVI_LOCAL_UNI_PER_DOLLAR: 0.7,
  }),

  storageKey: 'finance-tracker:v1',
});

export const cardById = (id) => CONFIG.cards.find((c) => c.id === id) || null;
export const channelById = (id) => CONFIG.channels.find((c) => c.id === id) || null;
