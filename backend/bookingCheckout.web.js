import { Permissions, webMethod } from "wix-web-module";

import {
    services,
    resources,
    serviceOptionsAndVariants
} from "@wix/bookings";

import { bookings } from "wix-bookings.v2";
import { checkout } from "wix-ecom-backend";
import { elevate } from "wix-auth";

import {
    getAvailableTimes
} from "backend/bookingAvailability.web";

import {
    calculateMassagePrice,
    getStaffKey,
    DEEP_TISSUE_ID
} from "backend/massagePricing";

const TIME_ZONE = "Europe/London";

const BOOKINGS_APP_ID =
    "13d21c63-b5ec-5912-8397-c3a5ddb27a97";

const createBookingElevated =
    elevate(bookings.createBooking);

const createCheckoutElevated =
    elevate(checkout.createCheckout);

const getResourceElevated =
    elevate(resources.getResource);

const getVariantsElevated = elevate(
    serviceOptionsAndVariants
        .getServiceOptionsAndVariantsByServiceId
);

// ==========================================
// LONDON DATE FORMATTER
// ==========================================

const londonFormatter = new Intl.DateTimeFormat(
    "en-GB",
    {
        timeZone: TIME_ZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23"
    }
);

// ==========================================
// HELPERS
// ==========================================

function requiredString(value, code) {

    if (
        typeof value !== "string" ||
        !value.trim()
    ) {
        throw new Error(code);
    }

    return value.trim();

}

function pennies(value) {

    return Math.round(Number(value) * 100);

}

function localPart(value) {

    return String(value || "").slice(0, 19);

}

function londonParts(date) {

    const parts =
        londonFormatter.formatToParts(date);

    const get = type =>
        parts.find(part => part.type === type)?.value;

    return (
        get("year") + "-" +
        get("month") + "-" +
        get("day") + "T" +
        get("hour") + ":" +
        get("minute") + ":" +
        get("second")
    );

}

function londonToUtc(value) {

    const local = localPart(value);

    if (
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(local)
    ) {
        throw new Error("INVALID_LONDON_TIME");
    }

    const base = Date.parse(local + "Z");

    if (!Number.isFinite(base)) {

        throw new Error("INVALID_LONDON_TIME");

    }

    const candidates = [

        base,

        base - 3600000,

        base + 3600000

    ].filter(timestamp =>

        londonParts(new Date(timestamp)) === local

    );

    if (candidates.length !== 1) {

        throw new Error("AMBIGUOUS_LONDON_TIME");

    }

    return new Date(candidates[0]).toISOString();

}

// ==========================================
// RESOURCE VERIFICATION
// ==========================================

function resourceFromSlot(slot, resourceId) {

    for (
        const group of slot.availableResources || []
    ) {

        for (
            const resource of group.resources || []
        ) {

            const id =
                resource._id ||
                resource.id ||
                resource.resourceId;

            if (id === resourceId) {

                return resource;

            }

        }

    }

    return null;

}

async function getResourceScheduleId(resourceId) {

    const response =
        await getResourceElevated(resourceId);

    const resource =
        response?.resource || response;

    const actualId =
        resource?._id ||
        resource?.id;

    if (
        actualId &&
        actualId !== resourceId
    ) {

        throw new Error("RESOURCE_ID_MISMATCH");

    }

    const scheduleId =
        resource?.eventsSchedule?.scheduleId ||
        resource?.scheduleId;

    if (!scheduleId) {

        console.error(
            "RESOURCE_SCHEDULE_NOT_FOUND",
            { resourceId, resource }
        );

        throw new Error(
            "RESOURCE_SCHEDULE_NOT_FOUND"
        );

    }

    return scheduleId;

}

// ==========================================
// BOOKING LOCATION
// ==========================================

function normalizeBookingLocation(location) {

    if (
        !location ||
        typeof location !== "object"
    ) {

        throw new Error(
            "BOOKING_LOCATION_MISSING"
        );

    }

    const typeMap = {

        BUSINESS: "OWNER_BUSINESS",

        OWNER_BUSINESS: "OWNER_BUSINESS",

        OWNER_CUSTOM: "OWNER_CUSTOM",

        CUSTOM: "CUSTOM",

        UNDEFINED: "UNDEFINED"

    };

    const rawType = String(
        location.locationType || ""
    ).toUpperCase();

    const locationType = typeMap[rawType];

    if (!locationType) {

        console.error(
            "UNSUPPORTED_BOOKING_LOCATION",
            location
        );

        throw new Error(
            "UNSUPPORTED_BOOKING_LOCATION"
        );

    }

    return {

        ...location,

        locationType

    };

}

// ==========================================
// DEEP TISSUE DURATION VARIANTS
// ==========================================

async function getDurationChoice(
    serviceId,
    durationMinutes,
    expectedSubtotal
) {

    const response =
        await getVariantsElevated(serviceId);

    const details =

        response?.serviceVariants ||

        response?.serviceOptionsAndVariants ||

        response;

    const options =
        details?.options?.values || [];

    const variants =
        details?.variants?.values || [];

    const durationOption = options.find(
        option =>

            option.type === "CUSTOM" &&

            option.customData?.name === "Duration"
    );

    if (!durationOption) {

        console.error(
            "DURATION_OPTION_NOT_FOUND",
            options
        );

        throw new Error(
            "DURATION_OPTION_NOT_FOUND"
        );

    }

    const optionId =

        durationOption._id ||

        durationOption.id;

    if (!optionId) {

        throw new Error(
            "DURATION_OPTION_ID_MISSING"
        );

    }

    const matching = variants.filter(
        variant =>

            (variant.choices || []).some(
                choice =>

                    choice.optionId === optionId &&

                    String(choice.custom) ===
                        String(durationMinutes)
            )

    );

    if (matching.length !== 1) {

        console.error(
            "DURATION_VARIANT_NOT_FOUND",
            {
                durationMinutes,
                options,
                variants
            }
        );

        throw new Error(
            "DURATION_VARIANT_NOT_FOUND"
        );

    }

    const variant = matching[0];

    const variantPrice = Number(
        variant?.price?.value
    );

    if (

        !Number.isFinite(variantPrice) ||

        pennies(variantPrice) !==
            pennies(expectedSubtotal) ||

        variant?.price?.currency !== "GBP"

    ) {

        console.error(
            "DURATION_VARIANT_PRICE_MISMATCH",
            {
                durationMinutes,
                expectedSubtotal,
                variantPrice,
                variant
            }
        );

        throw new Error(
            "DURATION_VARIANT_PRICE_MISMATCH"
        );

    }

    const selectedChoice =
        variant.choices.find(
            choice =>

                choice.optionId === optionId &&

                String(choice.custom) ===
                    String(durationMinutes)
        );

    if (!selectedChoice) {

        throw new Error(
            "DURATION_CHOICE_MISSING"
        );

    }

    console.log(
        "DURATION_VARIANT_VERIFIED",
        {
            durationMinutes,
            optionId,
            variantPrice,
            selectedChoice
        }
    );

    return {

        numberOfParticipants: 1,

        choices: [

            {

                optionId,

                custom: String(durationMinutes)

            }

        ]

    };

}

// ==========================================
// VERIFY BOOKING
// ==========================================

async function verifyBooking(input) {

    if (
        !input ||
        typeof input !== "object"
    ) {

        throw new Error("INVALID_BOOKING");

    }

    const serviceId = requiredString(
        input.serviceId,
        "INVALID_SERVICE_ID"
    );

    const resourceId = requiredString(
        input.resourceId,
        "INVALID_RESOURCE_ID"
    );

    const startDate = requiredString(
        input.startDate,
        "INVALID_START_DATE"
    );

    const endDate = requiredString(
        input.endDate,
        "INVALID_END_DATE"
    );

    const durationMinutes = Number(
        input.durationMinutes
    );

    if (

        !Number.isInteger(durationMinutes) ||

        durationMinutes <= 0

    ) {

        throw new Error("INVALID_DURATION");

    }

    const staffKey = getStaffKey(resourceId);

    if (

        staffKey !== "siuzanna" &&

        staffKey !== "vitaliia"

    ) {

        throw new Error("INVALID_STAFF");

    }

    const utcStart = londonToUtc(startDate);

    const utcEnd = londonToUtc(endDate);

    const reservedMinutes = Math.round(
        (
            Date.parse(utcEnd) -
            Date.parse(utcStart)
        ) / 60000
    );

    if (reservedMinutes <= 0) {

        throw new Error("INVALID_SLOT");

    }

    if (

        serviceId === DEEP_TISSUE_ID &&

        reservedMinutes !== 90

    ) {

        throw new Error(
            "INVALID_DEEP_TISSUE_SLOT"
        );

    }

    if (

        serviceId === DEEP_TISSUE_ID &&

        ![60, 75, 90].includes(durationMinutes)

    ) {

        throw new Error(
            "INVALID_DEEP_TISSUE_DURATION"
        );

    }

    const date =
        localPart(startDate).slice(0, 10);

    // Fetch service and availability in parallel.

    const [response, slots] =
        await Promise.all([

            services.getService(serviceId),

            getAvailableTimes(
                serviceId,
                date,
                staffKey
            )

        ]);

    const service =
        response?.service || response;

    if (!service?.name) {

        throw new Error(
            "SERVICE_NAME_NOT_FOUND"
        );

    }

    const price = calculateMassagePrice({

        serviceId,

        serviceName: service.name,

        resourceId,

        durationMinutes

    });

    if (

        price.currency !== "GBP" ||

        !Number.isFinite(price.subtotal) ||

        !Number.isFinite(price.discount) ||

        !Number.isFinite(price.total) ||

        price.total <= 0 ||

        pennies(price.subtotal) -
            pennies(price.discount) !==
            pennies(price.total)

    ) {

        throw new Error("INVALID_PRICE");

    }

    if (!Array.isArray(slots)) {

        throw new Error(
            "INVALID_AVAILABILITY_RESPONSE"
        );

    }

    const slot = slots.find(
        item =>

            localPart(item.startDate) ===
                localPart(startDate) &&

            localPart(item.endDate) ===
                localPart(endDate) &&

            Boolean(
                resourceFromSlot(
                    item,
                    resourceId
                )
            )
    );

    if (!slot) {

        throw new Error("SLOT_NOT_AVAILABLE");

    }

    return {

        serviceId,

        serviceName: service.name,

        resourceId,

        staffKey,

        startDate,

        endDate,

        utcStart,

        utcEnd,

        durationMinutes,

        reservedMinutes,

        price,

        slot

    };

}

// ==========================================
// CHECKOUT PREVIEW
// ==========================================

export const previewBookingCheckout = webMethod(

    Permissions.Anyone,

    async input => {

        const data = await verifyBooking(input);

        return {

            valid: true,

            serviceId: data.serviceId,

            serviceName: data.serviceName,

            resourceId: data.resourceId,

            staffName:

                data.staffKey === "siuzanna"

                    ? "Siuzanna"

                    : "Vitaliia",

            durationMinutes:
                data.durationMinutes,

            reservedMinutes:
                data.reservedMinutes,

            startDate: data.startDate,

            endDate: data.endDate,

            timeZone: TIME_ZONE,

            currency: data.price.currency,

            subtotal: data.price.subtotal,

            discount: data.price.discount,

            total: data.price.total,

            message:
                "Price and availability verified"

        };

    }

);

// ==========================================
// CREATE BOOKING AND CHECKOUT
// ==========================================

export const startBookingCheckout = webMethod(

    Permissions.Anyone,

    async input => {

        const data = await verifyBooking(input);

        const client = input.client || {};

        // ==================================
        // CUSTOMER DETAILS
        // ==================================

        const fullName = requiredString(

            client.name,

            "CLIENT_NAME_REQUIRED"

        );

        const email = requiredString(

            client.email,

            "CLIENT_EMAIL_REQUIRED"

        );

        if (
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
        ) {

            throw new Error("INVALID_EMAIL");

        }

        const parts = fullName.split(/\s+/);

        const firstName = parts.shift() || "";

        const lastName = parts.join(" ");

        // ==================================
        // VERIFY VARIANT AND RESOURCE
        // ==================================

        const [

            participantSelection,

            resourceScheduleId

        ] = await Promise.all([

            data.serviceId === DEEP_TISSUE_ID

                ? getDurationChoice(

                    data.serviceId,

                    data.durationMinutes,

                    data.price.subtotal

                )

                : Promise.resolve(null),

            getResourceScheduleId(
                data.resourceId
            )

        ]);

        const scheduleId =
            data.slot.scheduleId;

        const location =
            normalizeBookingLocation(
                data.slot.location
            );

        if (!scheduleId || !location) {

            throw new Error(
                "WIX_SLOT_DETAILS_MISSING"
            );

        }

        console.log(

            "BOOKING_SLOT_VERIFIED",

            {

                serviceId: data.serviceId,

                resourceId: data.resourceId,

                scheduleId,

                resourceScheduleId,

                durationMinutes:
                    data.durationMinutes,

                utcStart: data.utcStart,

                utcEnd: data.utcEnd,

                expectedPrice: data.price.total

            }

        );

        // ==================================
        // BOOKING PAYLOAD
        // ==================================

        /** @type {any} */

        const bookingPayload = {

            bookedEntity: {

                slot: {

                    serviceId: data.serviceId,

                    scheduleId,

                    startDate: data.utcStart,

                    endDate: data.utcEnd,

                    timezone: TIME_ZONE,

                    resource: {

                        _id: data.resourceId,

                        scheduleId:
                            resourceScheduleId

                    },

                    location

                }

            },

            contactDetails: {

                firstName,

                lastName,

                email,

                phone: String(client.phone || "")
                    .trim()
                    .replace(/[\s().-]/g, "")
                    .replace(/^00/, "+")
                    .replace(/^0/, "+44")

            },

            selectedPaymentOption: "ONLINE"

        };

        // ==================================
        // DEEP TISSUE VARIANTS
        // ==================================

        if (participantSelection) {

            bookingPayload.participantsChoices = {

                serviceChoices: [

                    participantSelection

                ]

            };

        } else {

            bookingPayload.totalParticipants = 1;

        }

        // ==================================
        // CREATE BOOKING
        // ==================================

        const created =
            await createBookingElevated(

                bookingPayload,

                {}

            );

        const bookingId =

            created?.booking?._id ||

            created?.booking?.id;

        if (!bookingId) {

            throw new Error("BOOKING_ID_MISSING");

        }

        console.log(

            "BOOKING_CREATED",

            { bookingId }

        );

        // ==================================
        // CREATE STANDARD CHECKOUT
        // ==================================

        const checkoutOptions = {

            channelType: "WEB",

            lineItems: [{

                quantity: 1,

                catalogReference: {

                    appId: BOOKINGS_APP_ID,

                    catalogItemId: bookingId

                }

            }]

        };

        const createdCheckout =

            await createCheckoutElevated(

                /** @type {any} */ (checkoutOptions)

            );

        const checkoutId =

            createdCheckout?._id ||

            createdCheckout?.id;

        if (!checkoutId) {

            throw new Error(
                "CHECKOUT_ID_MISSING"
            );

        }

        // ==================================
        // STANDARD PRICE
        // NO AUTOMATIC COUPONS
        // ==================================

        const finalCheckout = createdCheckout;

        // ==================================
        // VERIFY FINAL CHECKOUT PRICE
        // ==================================

        const actualTotal = Number(

            finalCheckout?.priceSummary
                ?.total?.amount

        );

        const actualCurrency =
            finalCheckout?.currency;

        if (

            !Number.isFinite(actualTotal) ||

            pennies(actualTotal) !==
                pennies(data.price.total) ||

            actualCurrency !== "GBP"

        ) {

            console.error(

                "CHECKOUT_PRICE_MISMATCH",

                {

                    bookingId,

                    checkoutId,

                    expectedTotal:
                        data.price.total,

                    actualTotal,

                    actualCurrency,

                    staffKey: data.staffKey

                }

            );

            throw new Error(
                "CHECKOUT_PRICE_MISMATCH"
            );

        }

        // ==================================
        // CHECKOUT SUCCESS
        // ==================================

        console.log(

            "CHECKOUT_CREATED",

            {

                bookingId,

                checkoutId,

                total: actualTotal,

                currency: actualCurrency

            }

        );

        return {

            success: true,

            bookingId,

            checkoutId,

            total: actualTotal,

            currency: "GBP"

        };

    }

);

// ==========================================
// DIAGNOSTICS: DEEP TISSUE VARIANTS
// ==========================================

export const inspectDeepTissueVariants = webMethod(

    Permissions.Admin,

    async () => {

        const response =
            await getVariantsElevated(
                DEEP_TISSUE_ID
            );

        const details =

            response?.serviceVariants ||

            response?.serviceOptionsAndVariants ||

            response;

        console.log(

            "DEEP_TISSUE_OPTIONS",

            JSON.stringify(
                details?.options,
                null,
                2
            )

        );

        console.log(

            "DEEP_TISSUE_VARIANT_PRICES",

            JSON.stringify(
                details?.variants,
                null,
                2
            )

        );

        return {

            options: details?.options,

            variants: details?.variants

        };

    }

);