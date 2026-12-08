import wixLocation from "wix-location";
import wixEcomFrontend from "wix-ecom-frontend";
import {
    previewBookingCheckout,
    startBookingCheckout
} from "backend/bookingCheckout.web";

const SIUZANNA_ID = "57f113da-9e4d-42f0-b0a6-1d3dc447684d";
const VITALIIA_ID = "92ddbb2b-7a63-4120-a2f6-2023e102e8a9";
const DEEP_TISSUE_ID = "d41bf996-d58b-45c4-bad8-9441c14764b8";
const BACK_MASSAGE_ID = "e5378174-496b-4dac-8131-d6bbde138f03";

function getCalendarReturnUrl(value) {
    if (typeof value !== "string" || !value.trim()) {
        return null;
    }
    try {
        const currentUrl = new URL(wixLocation.url);
        const targetUrl = new URL(value, currentUrl.origin);
        if (targetUrl.origin !== currentUrl.origin) {
            return null;
        }
        const path = targetUrl.pathname.replace(/\/+/g, "/");
        if (!/^\/booking-calendar\/[^/]+\/?$/.test(path)) {
            return null;
        }
        return path;
    } catch (error) {
        console.error("INVALID_CALENDAR_RETURN_URL", error);
        return null;
    }
}

$w.onReady(function () {
    const query = wixLocation.query;
    const calendarReturnUrl = getCalendarReturnUrl(query.returnUrl);
    const serviceId = String(query.bookings_serviceId || "");
    const resourceId = String(query.bookings_resourceId || "");
    const startDate = String(query.bookings_startDate || "");
    const endDate = String(query.bookings_endDate || "");
    const htmlElement = $w("#html2");

    const staffName =
        resourceId === SIUZANNA_ID ? "Siuzanna"
        : resourceId === VITALIIA_ID ? "Vitaliia"
        : "Unknown";

    let serviceName = "";
    let requestCounter = 0;
    let checkoutBusy = false;
    let initialized = false;

    function slotMinutes(start, end) {
        const pattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/;
        const a = String(start).match(pattern);
        const b = String(end).match(pattern);
        if (!a || !b) return null;
        const first = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]), Number(a[4]), Number(a[5]));
        const last = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]), Number(b[4]), Number(b[5]));
        const minutes = Math.round((last - first) / 60000);
        return minutes > 0 ? minutes : null;
    }

    const reservedMinutes = slotMinutes(startDate, endDate);
    let selectedDuration =
        serviceId === DEEP_TISSUE_ID ? 90
        : serviceId === BACK_MASSAGE_ID ? 40
        : reservedMinutes;

    function sendBookingData() {
        htmlElement.postMessage({
            type: "BOOKING_DATA",
            payload: {
                serviceId,
                resourceId,
                staffName,
                serviceName,
                startDate,
                endDate,
                durationMinutes: selectedDuration
            }
        });
    }

    function sendStatus(status, message) {
        htmlElement.postMessage({
            type: "BOOKING_CHECKOUT_STATUS",
            payload: { status, message }
        });
        if (status === "error") {
            htmlElement.postMessage({
                type: "BOOKING_CHECKOUT_RESPONSE",
                payload: { success: false, message }
            });
        }
    }

    async function validateDuration(minutes) {
        const duration = Number(minutes);
        if (!Number.isInteger(duration) || duration <= 0) {
            sendStatus("error", "Invalid massage duration.");
            return null;
        }
        selectedDuration = duration;
        const currentRequest = ++requestCounter;
        htmlElement.postMessage({
            type: "CHECKOUT_PREVIEW_LOADING",
            payload: { durationMinutes: duration }
        });
        try {
            const result = await previewBookingCheckout({
                serviceId,
                resourceId,
                startDate,
                endDate,
                durationMinutes: duration
            });
            if (currentRequest !== requestCounter) return null;
            const validAmounts = [result?.subtotal, result?.discount, result?.total].every(
                value => typeof value === "number" && Number.isFinite(value) && value >= 0
            );
            const valid =
                result?.valid === true &&
                result.serviceId === serviceId &&
                result.resourceId === resourceId &&
                result.startDate === startDate &&
                result.endDate === endDate &&
                Number(result.durationMinutes) === duration &&
                result.currency === "GBP" &&
                validAmounts &&
                Math.abs(result.subtotal - result.discount - result.total) < 0.001;
            if (result?.serviceName) {
                serviceName = String(result.serviceName);
            }
            htmlElement.postMessage({
                type: "CHECKOUT_PREVIEW_RESULT",
                payload: {
                    valid,
                    serviceName,
                    durationMinutes: duration,
                    subtotal: valid ? result.subtotal : null,
                    discount: valid ? result.discount : null,
                    total: valid ? result.total : null,
                    currency: "GBP",
                    message: valid
                        ? "Booking and price verified"
                        : result?.message || "Booking could not be verified."
                }
            });
            if (!valid) return null;
            return result;
        } catch (error) {
            if (currentRequest !== requestCounter) return null;
            const errorMessage = error?.message || "Could not verify booking.";
            htmlElement.postMessage({
                type: "CHECKOUT_PREVIEW_RESULT",
                payload: {
                    valid: false,
                    serviceName,
                    durationMinutes: duration,
                    subtotal: null,
                    discount: null,
                    total: null,
                    currency: "GBP",
                    message: errorMessage
                }
            });
            return null;
        }
    }

    async function handleBookNow(request) {
        if (checkoutBusy) return;
        checkoutBusy = true;
        try {
            const client = request?.client || {};
            const name = String(client.name || "").trim();
            const email = String(client.email || "").trim();
            const phone = String(client.phone || "").trim();
            const clientMessage = String(client.message || "").trim();
            if (!name) throw new Error("Please enter your name.");
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                throw new Error("Please enter a valid email address.");
            }
            if (
                request.serviceId !== serviceId ||
                request.resourceId !== resourceId ||
                request.startDate !== startDate ||
                (request.endDate && request.endDate !== endDate)
            ) {
                throw new Error("Booking details do not match.");
            }
            const duration = Number(request.durationMinutes);
            if (!Number.isInteger(duration) || duration <= 0) {
                throw new Error("Invalid massage duration.");
            }
            sendStatus("checking", "Checking availability and price...");
            const verified = await validateDuration(duration);
            if (!verified?.valid) {
                throw new Error("Booking unavailable or price not verified.");
            }
            sendStatus("checking", "Creating secure payment...");
            const result = await startBookingCheckout({
                serviceId,
                resourceId,
                startDate,
                endDate,
                durationMinutes: duration,
                client: { name, email, phone, message: clientMessage }
            });
            if (!result?.success || !result.checkoutId) {
                throw new Error("CHECKOUT_NOT_CREATED");
            }
            sendStatus("redirecting", "Opening secure payment...");
            await wixEcomFrontend.navigateToCheckoutPage(result.checkoutId);
        } catch (error) {
            sendStatus("error", error?.message || "Unable to prepare payment.");
        } finally {
            checkoutBusy = false;
        }
    }

    htmlElement.onMessage(async event => {
        const message = event.data;
        if (!message?.type) return;

        if (message.type === "BOOKING_GO_BACK") {
            if (calendarReturnUrl) {
                wixLocation.to(calendarReturnUrl);
            } else {
                sendStatus("error", "Please reopen the service from the booking menu.");
            }
            return;
        }

        if (message.type === "BOOKING_FORM_READY") {
            sendBookingData();
            if (!initialized) {
                initialized = true;
                if (serviceId && resourceId && startDate && endDate && selectedDuration) {
                    await validateDuration(selectedDuration);
                }
            }
            return;
        }

        if (message.type === "BOOKING_DURATION_CHANGED") {
            if (checkoutBusy) return;
            await validateDuration(
                message.durationMinutes ?? message.payload?.durationMinutes
            );
            return;
        }

        if (message.type === "BOOKING_CHECKOUT_REQUEST") {
            await handleBookNow(message.payload || {});
        }
    });
});