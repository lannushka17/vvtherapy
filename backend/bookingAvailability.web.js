import { Permissions, webMethod } from "wix-web-module";

import {
    availabilityTimeSlots,
    staffMembers,
    services
} from "@wix/bookings";

const TIME_ZONE = "Europe/London";

const ALLOWED_STAFF = [
    "all",
    "vitaliia",
    "siuzanna"
];

// ==========================================
// PERFORMANCE SETTINGS
// ==========================================

// Кеш доступності для календаря: 30 секунд.
const AVAILABILITY_CACHE_TTL = 30 * 1000;

// Кеш інформації про майстрів: 5 хвилин.
const STAFF_CACHE_TTL = 5 * 60 * 1000;

// Кеш ресурсних типів послуг: 5 хвилин.
const SERVICE_CACHE_TTL = 5 * 60 * 1000;

// Кількість паралельних запитів календаря.
const MONTH_BATCH_SIZE = 5;

// Обмеження розміру кешу.
const MAX_CACHE_ENTRIES = 500;

// ==========================================
// CACHE
// ==========================================

const availabilityCache = new Map();
const staffCache = new Map();
const serviceCache = new Map();

const pendingRequests = new Map();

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

function writeCache(cache, key, value, ttl) {

    const now = Date.now();

    for (const [entryKey, entry] of cache) {

        if (entry.expiresAt <= now) {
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
        expiresAt: now + ttl
    });

    return value;
}

// Об'єднання одночасних однакових запитів.
async function deduplicateRequest(key, loader) {

    if (pendingRequests.has(key)) {
        return pendingRequests.get(key);
    }

    const promise = Promise.resolve()
        .then(loader);

    pendingRequests.set(key, promise);

    try {

        return await promise;

    } finally {

        if (pendingRequests.get(key) === promise) {
            pendingRequests.delete(key);
        }
    }
}

// ==========================================
// DATE HELPERS
// ==========================================

const londonDateFormatter =
    new Intl.DateTimeFormat("en-GB", {
        timeZone: TIME_ZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    });

function getLondonToday() {

    const parts =
        londonDateFormatter.formatToParts(
            new Date()
        );

    const values = {};

    for (const part of parts) {
        values[part.type] = part.value;
    }

    return (
        values.year + "-" +
        values.month + "-" +
        values.day
    );
}

function normalizeStaff(value) {

    return String(value || "all")
        .trim()
        .toLowerCase();
}

function validateDate(date) {

    if (
        typeof date !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date)
    ) {
        throw new Error("INVALID_DATE");
    }

    const [year, month, day] =
        date.split("-").map(Number);

    const parsed = new Date(
        Date.UTC(year, month - 1, day)
    );

    if (
        parsed.getUTCFullYear() !== year ||
        parsed.getUTCMonth() + 1 !== month ||
        parsed.getUTCDate() !== day
    ) {
        throw new Error("INVALID_DATE");
    }
}

function validateServiceId(serviceId) {

    if (
        typeof serviceId !== "string" ||
        !serviceId.trim()
    ) {
        throw new Error("INVALID_SERVICE_ID");
    }
}

function validateStaff(selectedStaff) {

    const staff = normalizeStaff(selectedStaff);

    if (!ALLOWED_STAFF.includes(staff)) {
        throw new Error("INVALID_STAFF");
    }

    return staff;
}

// ==========================================
// STAFF
// ==========================================

async function loadStaff(useCache = false) {

    const key = "booking-staff";

    if (useCache) {

        const cached = readCache(
            staffCache,
            key
        );

        if (cached !== undefined) {
            return cached;
        }
    }

    const loader = async () => {

        const result =
            await staffMembers.queryStaffMembers(
                {
                    cursorPaging: {
                        limit: 100
                    }
                },
                {
                    fields: [
                        "RESOURCE_DETAILS"
                    ]
                }
            );

        const staff =
            (result.staffMembers || [])
                .map(person => ({
                    key: normalizeStaff(
                        person.name
                    ),

                    id:
                        person._id ||
                        person.id,

                    name: person.name,

                    resourceId:
                        person.resourceId
                }));

        if (useCache) {

            writeCache(
                staffCache,
                key,
                staff,
                STAFF_CACHE_TTL
            );
        }

        return staff;
    };

    if (!useCache) {
        return loader();
    }

    return deduplicateRequest(
        "staff:" + key,
        loader
    );
}

// ==========================================
// SERVICE RESOURCE TYPE
// ==========================================

async function loadServiceResourceType(
    serviceId,
    useCache = false
) {

    if (useCache) {

        const cached = readCache(
            serviceCache,
            serviceId
        );

        if (cached !== undefined) {
            return cached;
        }
    }

    const loader = async () => {

        const result =
            await services.getService(
                serviceId,
                {
                    conditionalFields: [
                        "RESOURCE_TYPE_DETAILS",
                        "RESOURCE_DETAILS"
                    ]
                }
            );

        const service =
            result.service || result;

        const resourceTypeId =
            service.primaryResourceType;

        if (!resourceTypeId) {

            throw new Error(
                "STAFF_RESOURCE_TYPE_NOT_FOUND"
            );
        }

        if (useCache) {

            writeCache(
                serviceCache,
                serviceId,
                resourceTypeId,
                SERVICE_CACHE_TTL
            );
        }

        return resourceTypeId;
    };

    if (!useCache) {
        return loader();
    }

    return deduplicateRequest(
        "service:" + serviceId,
        loader
    );
}

// ==========================================
// STAFF FILTER
// ==========================================

async function createStaffFilter(
    serviceId,
    selectedStaff,
    useCache = false
) {

    if (selectedStaff === "all") {
        return null;
    }

    // Незалежні запити виконуються паралельно.
    const [staff, resourceTypeId] =
        await Promise.all([

            loadStaff(useCache),

            loadServiceResourceType(
                serviceId,
                useCache
            )

        ]);

    const person = staff.find(
        item => item.key === selectedStaff
    );

    if (!person?.resourceId) {

        throw new Error(
            "STAFF_NOT_FOUND"
        );
    }

    return [{
        resourceTypeId,
        resourceIds: [
            person.resourceId
        ]
    }];
}

// ==========================================
// WIX AVAILABILITY API
// ==========================================

async function fetchAvailableTimes(
    serviceId,
    date,
    resourceTypes = null
) {

    const request = {

        serviceId,

        fromLocalDate:
            date + "T00:00:00",

        toLocalDate:
            date + "T23:59:59",

        timeZone: TIME_ZONE,

        bookable: true,

        cursorPaging: {
            limit: 100
        }
    };

    if (resourceTypes) {
        request.resourceTypes = resourceTypes;
    }

    const response =
        await availabilityTimeSlots
            .listAvailabilityTimeSlots(
                request
            );

    let slots = response.timeSlots || [];

// Remove identical Deep Tissue Massage slots

if (serviceId === "d41bf996-d58b-45c4-bad8-9441c14764b8") {

    const uniqueSlots = new Map();

    for (const slot of slots) {

        const key = JSON.stringify([
            slot.localStartDate,
            slot.localEndDate,
            slot.utcStartDate,
            slot.utcEndDate,
            slot.scheduleId,
            slot.availableResources || [],
            slot.location || null,
            slot.bookable
        ]);

        if (!uniqueSlots.has(key)) {
            uniqueSlots.set(key, slot);
        }
    }

    


    slots = [...uniqueSlots.values()];
}

    return slots

        .filter(slot =>
            slot.bookable === true &&
            slot.localStartDate &&
            slot.localEndDate
        )

        .map(slot => ({

            time:
                slot.localStartDate.slice(11, 16),

            startDate:
                slot.localStartDate,

            endDate:
                slot.localEndDate,

            localStartDate:
                slot.localStartDate,

            localEndDate:
                slot.localEndDate,

            availableResources:
                slot.availableResources || [],

            location:
                slot.location || null,

            scheduleId:
                slot.scheduleId || null,

            utcStartDate:
                slot.utcStartDate || null,

            utcEndDate:
                slot.utcEndDate || null

        }));
}

// ==========================================
// CACHED CALENDAR AVAILABILITY
// ==========================================

function availabilityCacheKey(
    serviceId,
    date,
    staff
) {

    return JSON.stringify([
        serviceId,
        date,
        staff
    ]);
}

async function fetchCachedAvailableTimes(
    serviceId,
    date,
    staff,
    resourceTypes = undefined
) {

    const key = availabilityCacheKey(
        serviceId,
        date,
        staff
    );

    const cached = readCache(
        availabilityCache,
        key
    );

    if (cached !== undefined) {
        return cached;
    }

    return deduplicateRequest(
        "availability:" + key,

        async () => {

            // Повторна перевірка кешу.
            const existing = readCache(
                availabilityCache,
                key
            );

            if (existing !== undefined) {
                return existing;
            }

            const filter =
                resourceTypes !== undefined

                    ? resourceTypes

                    : await createStaffFilter(
                        serviceId,
                        staff,
                        true
                    );

            const slots =
                await fetchAvailableTimes(
                    serviceId,
                    date,
                    filter
                );

            writeCache(
                availabilityCache,
                key,
                slots,
                AVAILABILITY_CACHE_TTL
            );

            return slots;
        }
    );
}

// ==========================================
// PUBLIC: GET BOOKING STAFF
// ==========================================

export const getBookingStaff = webMethod(
    Permissions.Anyone,

    async () => {

        const staff = await loadStaff(true);

        return staff.map(person => ({

            id: person.id,

            name: person.name,

            resourceId: person.resourceId

        }));
    }
);

// ==========================================
// PUBLIC: LIVE AVAILABILITY
// ==========================================

// ВАЖЛИВО:
// Цей метод НЕ використовує кеш.
//
// Використовується для перевірки актуальної
// доступності перед бронюванням та оплатою.

export const getAvailableTimes = webMethod(
    Permissions.Anyone,

    async (
        serviceId,
        selectedDate,
        selectedStaff = "all"
    ) => {

        validateServiceId(serviceId);
        validateDate(selectedDate);

        const staff = validateStaff(
            selectedStaff
        );

        const resourceTypes =
            await createStaffFilter(
                serviceId,
                staff,
                false
            );

        return fetchAvailableTimes(
            serviceId,
            selectedDate,
            resourceTypes
        );
    }
);

// ==========================================
// PUBLIC: FAST CALENDAR AVAILABILITY
// ==========================================

// Новий метод лише для відображення
// вільних годин у календарі.
//
// Кеш діє максимум 30 секунд.

export const getCalendarAvailableTimes =
    webMethod(
        Permissions.Anyone,

        async (
            serviceId,
            selectedDate,
            selectedStaff = "all"
        ) => {

            validateServiceId(serviceId);
            validateDate(selectedDate);

            const staff = validateStaff(
                selectedStaff
            );

            if (
                selectedDate < getLondonToday()
            ) {
                return [];
            }

            return fetchCachedAvailableTimes(
                serviceId,
                selectedDate,
                staff
            );
        }
    );

// ==========================================
// PUBLIC: MONTH AVAILABILITY
// ==========================================

export const getMonthAvailability = webMethod(
    Permissions.Anyone,

    async (
        serviceId,
        year,
        month,
        selectedStaff = "all"
    ) => {

        validateServiceId(serviceId);

        if (
            !Number.isInteger(year) ||
            !Number.isInteger(month) ||
            year < 2020 ||
            year > 2100 ||
            month < 1 ||
            month > 12
        ) {

            throw new Error(
                "INVALID_MONTH"
            );
        }

        const staff = validateStaff(
            selectedStaff
        );

        const today = getLondonToday();

        const daysInMonth =
            new Date(
                Date.UTC(year, month, 0)
            ).getUTCDate();

        const availableDates = [];
        const unavailableDates = [];
        const errorDates = [];

        const datesToCheck = [];

        // ==================================
        // SKIP PAST DATES
        // ==================================

        for (
            let day = 1;
            day <= daysInMonth;
            day++
        ) {

            const date =

                year + "-" +

                String(month)
                    .padStart(2, "0") + "-" +

                String(day)
                    .padStart(2, "0");

            // Минулі дні не запитуємо у Wix.
            if (date < today) {

                unavailableDates.push(date);

                continue;
            }

            datesToCheck.push(date);
        }

        // Якщо весь місяць уже минув.
        if (datesToCheck.length === 0) {

            return {
                year,
                month,
                staff,
                availableDates,
                unavailableDates,
                errorDates
            };
        }

        // Отримуємо фільтр лише за потреби.
        const hasUncachedDates =
            datesToCheck.some(date =>

                readCache(
                    availabilityCache,

                    availabilityCacheKey(
                        serviceId,
                        date,
                        staff
                    )

                ) === undefined

            );

        const resourceTypes =
            hasUncachedDates

                ? await createStaffFilter(
                    serviceId,
                    staff,
                    true
                )

                : undefined;

        // ==================================
        // PARALLEL BATCHES
        // ==================================

        for (
            let index = 0;
            index < datesToCheck.length;
            index += MONTH_BATCH_SIZE
        ) {

            const batch = datesToCheck.slice(
                index,
                index + MONTH_BATCH_SIZE
            );

            const results =
                await Promise.allSettled(

                    batch.map(date =>

                        fetchCachedAvailableTimes(
                            serviceId,
                            date,
                            staff,
                            resourceTypes
                        )

                    )

                );

            results.forEach((result, i) => {

                const date = batch[i];

                if (
                    result.status === "rejected"
                ) {

                    console.error(
                        "MONTH_AVAILABILITY_ERROR",
                        date,
                        result.reason
                    );

                    errorDates.push(date);

                } else if (
                    result.value.length > 0
                ) {

                    availableDates.push(date);

                } else {

                    unavailableDates.push(date);
                }
            });
        }

        return {
            year,
            month,
            staff,
            availableDates,
            unavailableDates,
            errorDates
        };
    }
);

// ==========================================
// ADMIN: INSPECT BOOKING SERVICE
// ==========================================

export const inspectBookingService = webMethod(
    Permissions.Admin,

    async serviceId => {

        const response =
            await services.getService(
                serviceId,
                {
                    conditionalFields: [
                        "RESOURCE_TYPE_DETAILS",
                        "RESOURCE_DETAILS"
                    ]
                }
            );

        const service =
            response.service || response;

        return {

            id:
                service._id ||
                service.id,

            name:
                service.name,

            payment:
                service.payment || null,

            pricing:
                service.pricing || null,

            variants:
                service.variants || null
        };
    }
);

// ==========================================
// PUBLIC: GET SERVICE PRICING
// ==========================================

export const getBookingServicePricing =
    webMethod(
        Permissions.Anyone,

        async serviceId => {

            if (
                typeof serviceId !== "string" ||
                !/^[0-9a-f-]{36}$/i.test(serviceId)
            ) {

                throw new Error(
                    "INVALID_SERVICE_ID"
                );
            }

            const response =
                await services.getService(
                    serviceId
                );

            const service =
                response.service || response;

            const payment =
                service.payment || {};

            return {

                serviceId:
                    service._id ||
                    service.id,

                serviceName:
                    service.name || "",

                rateType:
                    payment.rateType || "",

                defaultPrice:
                    payment.varied?.defaultPrice ||
                    null,

                minPrice:
                    payment.varied?.minPrice ||
                    null,

                maxPrice:
                    payment.varied?.maxPrice ||
                    null
            };
        }
    );