# Quetzal Studio — Wix Bookings (Velo)

Local backup of custom booking flow for **Quetzal Studio** (London): calendar → booking form → Wix Checkout.

This folder is **not** a full Wix CLI site. Copy files into the Wix Editor (Velo) as described below.

## Structure

| Local path | Wix Editor |
|------------|------------|
| `pages/BookingCalendar.js` | Page code for **booking calendar** (HTML embed `#html1`) |
| `pages/BookingForm.js` | Page code for **booking form** (`/booking-form`, HTML embed `#html2`) |
| `public/booking-calendar.html` | HTML Component source on calendar page |
| `public/booking-form.html` | HTML Component source on form page |
| `backend/bookingAvailability.web.js` | Backend **Web Module** `bookingAvailability.web` |
| `backend/bookingCheckout.web.js` | Backend **Web Module** `bookingCheckout.web` |
| `backend/massagePricing.js` | Backend module `massagePricing` (import from checkout) |

## Pages and URLs

- Calendar: dynamic booking calendar URL pattern `/booking-calendar/{service-slug}` (must match `returnUrl` validation in `BookingForm.js`).
- Form: `/booking-form` with query params `bookings_*` and optional `returnUrl`.

## Staff and services (IDs)

| Resource | ID |
|----------|-----|
| Siuzanna | `57f113da-9e4d-42f0-b0a6-1d3dc447684d` |
| Vitaliia | `92ddbb2b-7a63-4120-a2f6-2023e102e8a9` |
| Deep Tissue Massage | `d41bf996-d58b-45c4-bad8-9441c14764b8` |
| Back Massage | `e5378174-496b-4dac-8131-d6bbde138f03` |

Time zone: `Europe/London`.

## Behaviour notes

- **Calendar → form**: one navigation with `returnUrl` set to the current calendar path (back button on the form).
- **Availability**: `getCalendarAvailableTimes` / month view use a short cache; `getAvailableTimes` is live before checkout.
- **Pricing**: `massagePricing.js` validates GBP totals against Wix variants at checkout.

## Setup on Wix

1. Enable Velo, Bookings, and Stores/checkout as needed.
2. Create backend files with the same module names as above.
3. Add HTML embeds `#html1` and `#html2` and paste the matching HTML files.
4. Paste page code into the corresponding pages.
5. Publish and test calendar selection, back navigation, duration change (Deep Tissue), and Pay Now → checkout.