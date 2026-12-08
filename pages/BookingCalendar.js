import wixWindow from "wix-window";
import wixLocation from "wix-location";

import {
    getBookingStaff,
    getAvailableTimes,
    getCalendarAvailableTimes,
    getMonthAvailability
} from "backend/bookingAvailability.web";

const TIME_ZONE = "Europe/London";

const STAFF_RESOURCES = {
    siuzanna: "57f113da-9e4d-42f0-b0a6-1d3dc447684d",
    vitaliia: "92ddbb2b-7a63-4120-a2f6-2023e102e8a9"
};

// ==========================================
// PERFORMANCE SETTINGS
// ==========================================

const CACHE_TTL = 30 * 1000;
const MAX_CACHE_ENTRIES = 150;

const timesCache = new Map();
const monthCache = new Map();

const pendingTimes = new Map();
const pendingMonths = new Map();

// ==========================================
// BOOKING STATE
// ==========================================

let serviceId = null;
let serviceName = "Back Massage";

let selectedDate = null;
let selectedStaff = "all";
let selectedSlot = null;

let requestNumber = 0;
let monthRequestNumber = 0;
let bookingRequestNumber = 0;

let htmlReady = false;
let bookingBusy = false;
let serviceLoadFailed = false;

// ==========================================
// CACHE HELPERS
// ==========================================

function readCache(cache, key) {

    const entry = cache.get(key);

    if (!entry) {
        return undefined;
    }

    if (Date.now() >= entry.expiresAt) {
        cache.delete(key);
        return undefined;
    }

    return entry.value;
}

function writeCache(cache, key, value, expiresAt) {

    if (expiresAt <= Date.now()) {
        return value;
    }

    for (const [entryKey, entry] of cache) {

        if (entry.expiresAt <= Date.now()) {
            cache.delete(entryKey);
        }

    }

    cache.delete(key);

    while (cache.size >= MAX_CACHE_ENTRIES) {

        const oldestKey =
            cache.keys().next().value;

        cache.delete(oldestKey);

    }

    cache.set(key, {
        value,
        expiresAt
    });

    return value;
}

async function cachedRequest(
    cache,
    pending,
    key,
    loader
) {

    const cached = readCache(cache, key);

    if (cached !== undefined) {
        return cached;
    }

    if (pending.has(key)) {
        return pending.get(key);
    }

    const startedAt = Date.now();

    const promise = Promise.resolve()
        .then(loader)
        .then(result => {

            writeCache(
                cache,
                key,
                result,
                startedAt + CACHE_TTL
            );

            return result;

        });

    pending.set(key, promise);

    try {

        return await promise;

    } finally {

        if (pending.get(key) === promise) {
            pending.delete(key);
        }

    }
}

function timesCacheKey(
    currentServiceId,
    date,
    staff
) {

    return JSON.stringify([
        currentServiceId,
        date,
        staff
    ]);

}

function monthCacheKey(
    currentServiceId,
    year,
    month,
    staff
) {

    return JSON.stringify([
        currentServiceId,
        year,
        month,
        staff
    ]);

}

// ==========================================
// FAST CALENDAR REQUESTS
// ==========================================

async function loadCachedTimes(
    currentServiceId,
    date,
    staff
) {

    const key = timesCacheKey(
        currentServiceId,
        date,
        staff
    );

    return cachedRequest(
        timesCache,
        pendingTimes,
        key,

        async () => {

            const result =
                await getCalendarAvailableTimes(
                    currentServiceId,
                    date,
                    staff
                );

            if (!Array.isArray(result)) {

                throw new Error(
                    "INVALID_AVAILABILITY_RESPONSE"
                );

            }

            return result;

        }
    );
}

async function loadCachedMonth(
    currentServiceId,
    year,
    month,
    staff
) {

    const key = monthCacheKey(
        currentServiceId,
        year,
        month,
        staff
    );

    const result = await cachedRequest(
        monthCache,
        pendingMonths,
        key,

        async () => {

            const data =
                await getMonthAvailability(
                    currentServiceId,
                    year,
                    month,
                    staff
                );

            if (
                !data ||
                !Array.isArray(data.availableDates) ||
                !Array.isArray(data.unavailableDates) ||
                !Array.isArray(data.errorDates)
            ) {

                throw new Error(
                    "INVALID_MONTH_RESPONSE"
                );

            }

            return data;

        }
    );

    if (result.errorDates.length > 0) {
        monthCache.delete(key);
    }

    return result;
}

// ==========================================
// HTML COMMUNICATION
// ==========================================

function sendToCalendar(message) {

    if (!htmlReady) {
        return;
    }

    $w("#html1").postMessage(message);

}

function sendServiceDetails() {

    if (!serviceId) {

        if (serviceLoadFailed) {

            sendToCalendar({
                type: "serviceError"
            });

        }

        return;

    }

    sendToCalendar({
        type: "serviceReady",
        name: serviceName
    });

}

// ==========================================
// STAFF HELPERS
// ==========================================

function normalizeStaff(value) {

    return String(value || "")
        .trim()
        .toLowerCase();

}

function getResourceId(resource) {

    if (
        !resource ||
        typeof resource !== "object"
    ) {
        return null;
    }

    return (
        resource.resourceId ||
        resource._id ||
        resource.id ||
        null
    );

}

function getSlotResources(slot) {

    const groups = Array.isArray(
        slot?.availableResources
    )
        ? slot.availableResources
        : [];

    const resources = [];

    for (const group of groups) {

        if (Array.isArray(group.resources)) {

            resources.push(
                ...group.resources
            );

        }

    }

    return resources;
}

function getStaffKeyByResourceId(resourceId) {

    if (
        resourceId ===
        STAFF_RESOURCES.siuzanna
    ) {
        return "siuzanna";
    }

    if (
        resourceId ===
        STAFF_RESOURCES.vitaliia
    ) {
        return "vitaliia";
    }

    return null;

}

function getStaffKeyFromResource(resource) {

    const resourceId =
        getResourceId(resource);

    const byId =
        getStaffKeyByResourceId(resourceId);

    if (byId) {
        return byId;
    }

    const byName =
        normalizeStaff(resource?.name);

    if (
        byName === "siuzanna" ||
        byName === "vitaliia"
    ) {
        return byName;
    }

    return null;

}

function slotMatchesSelectedTime(
    slot,
    targetSlot
) {

    if (!slot || !targetSlot) {
        return false;
    }

    return (
        slot.startDate === targetSlot.startDate &&
        slot.endDate === targetSlot.endDate
    );

}

// ==========================================
// LIVE THERAPIST VERIFICATION
// ==========================================

async function resolveTherapistForSlot(
    currentServiceId,
    date,
    staff,
    slot
) {

    const selectedKey =
        normalizeStaff(staff);

    const slotResources =
        getSlotResources(slot);

    const candidates = [];

    if (
        selectedKey === "siuzanna" ||
        selectedKey === "vitaliia"
    ) {

        candidates.push(selectedKey);

    } else {

        for (const resource of slotResources) {

            const key =
                getStaffKeyFromResource(resource);

            if (
                key &&
                !candidates.includes(key)
            ) {

                candidates.push(key);

            }

        }

        for (const key of [
            "siuzanna",
            "vitaliia"
        ]) {

            if (!candidates.includes(key)) {
                candidates.push(key);
            }

        }

    }

    async function checkCandidate(candidate) {

        try {

            const staffSlots =
                await getAvailableTimes(
                    currentServiceId,
                    date,
                    candidate
                );

            if (!Array.isArray(staffSlots)) {
                return null;
            }

            const matchingSlot =
                staffSlots.find(
                    availableSlot =>
                        slotMatchesSelectedTime(
                            availableSlot,
                            slot
                        )
                );

            if (!matchingSlot) {
                return null;
            }

            return {
                staff: candidate,
                resourceId:
                    STAFF_RESOURCES[candidate],
                slot: matchingSlot
            };

        } catch (error) {

            console.error(
                "THERAPIST AVAILABILITY CHECK ERROR:",
                candidate,
                error
            );

            return null;

        }

    }

    if (candidates.length === 1) {

        return checkCandidate(
            candidates[0]
        );

    }

    const results = await Promise.all(

        candidates.map(candidate =>
            checkCandidate(candidate)
        )

    );

    return results.find(
        result => result !== null
    ) || null;

}

// ==========================================
// LOAD AVAILABLE TIMES
// ==========================================

async function loadAvailableTimes() {

    if (!serviceId || !selectedDate) {
        return;
    }

    const currentRequest =
        ++requestNumber;

    const serviceToLoad = serviceId;
    const dateToLoad = selectedDate;
    const staffToLoad = selectedStaff;

    selectedSlot = null;

    const startedAt = Date.now();

    try {

        const slots = await loadCachedTimes(
            serviceToLoad,
            dateToLoad,
            staffToLoad
        );

        if (
            currentRequest !== requestNumber ||
            serviceToLoad !== serviceId ||
            dateToLoad !== selectedDate ||
            staffToLoad !== selectedStaff
        ) {
            return;
        }

        console.log(
            "CALENDAR_TIMES_LOADED",
            {
                date: dateToLoad,
                staff: staffToLoad,
                slots: slots.length,
                durationMs:
                    Date.now() - startedAt
            }
        );

        sendToCalendar({
            type: "availableTimes",
            date: dateToLoad,
            staff: staffToLoad,
            slots
        });

    } catch (error) {

        if (
            currentRequest !== requestNumber ||
            serviceToLoad !== serviceId ||
            dateToLoad !== selectedDate ||
            staffToLoad !== selectedStaff
        ) {
            return;
        }

        console.error(
            "AVAILABILITY ERROR:",
            error
        );

        sendToCalendar({
            type: "availabilityError",
            date: dateToLoad,
            staff: staffToLoad
        });

    }

}

// ==========================================
// LOAD MONTH
// ==========================================

async function handleLoadMonth(message) {

    if (!serviceId) {

        sendServiceDetails();

        return;

    }

    const year = Number(message.year);

    const month = Number(message.month);

    const staff =
        normalizeStaff(
            message.staff || "all"
        );

    const serviceToLoad = serviceId;

    const currentRequest =
        ++monthRequestNumber;

    const startedAt = Date.now();

    try {

        const result =
            await loadCachedMonth(
                serviceToLoad,
                year,
                month,
                staff
            );

        if (
            currentRequest !== monthRequestNumber ||
            serviceToLoad !== serviceId
        ) {
            return;
        }

        console.log(
            "CALENDAR_MONTH_LOADED",
            {
                year,
                month,
                staff,
                availableDays:
                    result.availableDates.length,
                durationMs:
                    Date.now() - startedAt
            }
        );

        sendToCalendar({
            type: "monthAvailability",
            requestId: message.requestId,
            ...result
        });

    } catch (error) {

        if (
            currentRequest !== monthRequestNumber ||
            serviceToLoad !== serviceId
        ) {
            return;
        }

        console.error(
            "MONTH AVAILABILITY ERROR:",
            error
        );

        sendToCalendar({
            type: "monthAvailabilityError",
            requestId: message.requestId,
            year,
            month,
            staff
        });

    }

}

// ==========================================
// NEXT BOOKING
// ==========================================

async function handleNextBooking(message) {

    if (bookingBusy) {
        return;
    }

    if (
        !serviceId ||
        !selectedDate ||
        !selectedSlot ||
        message.date !== selectedDate ||
        message.staff !== selectedStaff ||
        message.slot?.startDate !==
            selectedSlot.startDate ||
        message.slot?.endDate !==
            selectedSlot.endDate
    ) {

        console.error(
            "BOOKING SELECTION INCOMPLETE"
        );

        sendToCalendar({
            type: "bookingError",
            message:
                "Please select a date and time."
        });

        return;

    }

    bookingBusy = true;

    const currentBookingRequest =
        ++bookingRequestNumber;

    const dateToBook = selectedDate;
    const staffToBook = selectedStaff;
    const slotToBook = selectedSlot;
    const serviceToBook = serviceId;

    const startedAt = Date.now();

    function isCurrentBooking() {

        return (
            currentBookingRequest ===
                bookingRequestNumber &&
            dateToBook === selectedDate &&
            staffToBook === selectedStaff &&
            slotToBook === selectedSlot &&
            serviceToBook === serviceId
        );

    }

    try {

        sendToCalendar({
            type: "bookingLoading",
            message:
                "Checking availability..."
        });

        const resolved =
            await resolveTherapistForSlot(
                serviceToBook,
                dateToBook,
                staffToBook,
                slotToBook
            );

        if (!isCurrentBooking()) {
            return;
        }

        if (!resolved) {

            timesCache.delete(
                timesCacheKey(
                    serviceToBook,
                    dateToBook,
                    staffToBook
                )
            );

            console.error(
                "SELECTED THERAPIST NOT FOUND",
                {
                    selectedStaff: staffToBook,
                    selectedSlot: slotToBook
                }
            );

            sendToCalendar({
                type: "bookingError",
                message:
                    "This time is no longer available. " +
                    "Please choose another time."
            });

            return;

        }

        const resourceId =
            resolved.resourceId;

        const actualStaff =
            resolved.staff;

        console.log(
            "BOOKING THERAPIST RESOLVED:",
            {
                selectedStaff: staffToBook,
                actualStaff,
                resourceId,
                durationMs:
                    Date.now() - startedAt
            }
        );

const params = new URLSearchParams({

    bookings_serviceId:
        serviceToBook,

    bookings_resourceId:
        resourceId,

    bookings_startDate:
        resolved.slot.startDate.slice(0, 19) + ".000",

    bookings_endDate:
        resolved.slot.endDate.slice(0, 19) + ".000",

    bookings_timezone:
        TIME_ZONE

});

const locationId =
    resolved.slot.location?._id ||
    resolved.slot.location?.id;

if (locationId) {

    params.set(
        "bookings_locationId",
        locationId
    );

}

const calendarPath = new URL(wixLocation.url).pathname.replace(/\/+/g, "/");
        params.set("returnUrl", calendarPath);

        const nextUrl = "/booking-form?" + params.toString();

        console.log("NATIVE_BOOKING_FORM_URL", nextUrl);

        wixLocation.to(nextUrl);

    } catch (error) {

        if (!isCurrentBooking()) {
            return;
        }

        console.error(
            "BOOKING ERROR:",
            error
        );

        sendToCalendar({
            type: "bookingError",
            message:
                "Unable to continue booking. " +
                "Please try again."
        });

    } finally {

        bookingBusy = false;

        sendToCalendar({
            type: "bookingFinished"
        });

    }

}

// ==========================================
// LOAD SERVICE DETAILS
// ==========================================

async function initializeService() {

    try {

        const pageData =
            await wixWindow.getAppPageData();

        const service =
            pageData?.service ||
            pageData?.data?.service ||
            pageData;

        serviceId =
            service?._id ||
            service?.id ||
            null;

        if (!serviceId) {

            serviceLoadFailed = true;

            console.error(
                "SERVICE ID NOT FOUND",
                pageData
            );

            sendToCalendar({
                type: "serviceError"
            });

            return;

        }

        serviceName =
            service.name ||
            "Back Massage";

        sendServiceDetails();

    } catch (error) {

        serviceLoadFailed = true;

        console.error(
            "SERVICE LOADING ERROR:",
            error
        );

        sendToCalendar({
            type: "serviceError"
        });

    }

}

// ==========================================
// STAFF DIAGNOSTICS
// ==========================================

async function checkStaffConfiguration() {

    try {

        const staff =
            await getBookingStaff();

        console.log(
            "BOOKING STAFF:",
            staff
        );

        for (const person of staff) {

            const key =
                normalizeStaff(person.name);

            if (
                STAFF_RESOURCES[key] &&
                STAFF_RESOURCES[key] !==
                    person.resourceId
            ) {

                console.warn(
                    "STAFF RESOURCE ID MISMATCH:",
                    {
                        name: person.name,
                        expected:
                            STAFF_RESOURCES[key],
                        actual:
                            person.resourceId
                    }
                );

            }

        }

    } catch (error) {

        console.error(
            "STAFF LOADING ERROR:",
            error
        );

    }

}

// ==========================================
// PAGE READY
// ==========================================

$w.onReady(function () {

    $w("#html1").onMessage(async event => {

        const message = event.data;

        if (
            !message ||
            typeof message !== "object"
        ) {
            return;
        }

        switch (message.type) {

            case "htmlReady": {

                htmlReady = true;

                sendServiceDetails();

                break;

            }

            case "loadMonth": {

                await handleLoadMonth(
                    message
                );

                break;

            }

            case "dateSelected": {

                selectedDate =
                    message.date;

                selectedStaff =
                    message.staff || "all";

                selectedSlot = null;

                ++bookingRequestNumber;

                await loadAvailableTimes();

                break;

            }

            case "staffSelected": {

                selectedStaff =
                    message.staff || "all";

                selectedSlot = null;

                ++requestNumber;
                ++bookingRequestNumber;

                if (selectedDate) {
                    await loadAvailableTimes();
                }

                break;

            }

            case "timeSelected": {

                if (
                    message.date !== selectedDate ||
                    message.staff !== selectedStaff
                ) {
                    return;
                }

                selectedSlot =
                    message.slot;

                ++bookingRequestNumber;

                break;

            }

            case "selectionCleared": {

                selectedDate = null;
                selectedSlot = null;

                ++requestNumber;
                ++bookingRequestNumber;

                break;

            }

            case "nextBooking": {

                await handleNextBooking(
                    message
                );

                break;

            }

            default:
                break;

        }

    });

    initializeService();

    checkStaffConfiguration();

});
