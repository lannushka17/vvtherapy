export const STAFF = {
    siuzanna: "57f113da-9e4d-42f0-b0a6-1d3dc447684d",
    vitaliia: "92ddbb2b-7a63-4120-a2f6-2023e102e8a9"
};

export const DEEP_TISSUE_ID =
    "d41bf996-d58b-45c4-bad8-9441c14764b8";

export const BACK_MASSAGE_ID =
    "e5378174-496b-4dac-8131-d6bbde138f03";

const RULES = {
    "deep tissue massage": {
        durations: { 60: 70, 75: 77, 90: 95 }
    },
    "back massage": {
        durations: { 40: 55 }
    },
    "back, feet or legs massage": {
        durations: { 30: 45 }
    },
    "swedish massage": {
        durations: { 60: 70 }
    },
    "sports massage": {
        fixedPrice: 80,
        allowedStaff: ["vitaliia"]
    },
    "ultimate body & face rest": {
        fixedPrice: 110,
        allowedStaff: ["vitaliia"]
    }
};

function normalize(value) {
    return String(value || "")
        .trim()
        .toLowerCase()
        .replace(/\s+/g, " ");
}

export function getStaffKey(resourceId) {
    if (resourceId === STAFF.siuzanna) return "siuzanna";
    if (resourceId === STAFF.vitaliia) return "vitaliia";
    throw new Error("INVALID_STAFF");
}

export function getServiceKey(serviceId, serviceName) {
    if (serviceId === DEEP_TISSUE_ID) return "deep tissue massage";
    if (serviceId === BACK_MASSAGE_ID) return "back massage";
    const key = normalize(serviceName);
    if (!Object.prototype.hasOwnProperty.call(RULES, key)) {
        throw new Error("SERVICE_PRICE_NOT_CONFIGURED");
    }
    return key;
}

export function calculateMassagePrice({
    serviceId,
    serviceName,
    resourceId,
    durationMinutes
}) {
    const staffKey = getStaffKey(resourceId);
    const serviceKey = getServiceKey(serviceId, serviceName);
    const rule = RULES[serviceKey];

    if (rule.allowedStaff && !rule.allowedStaff.includes(staffKey)) {
        throw new Error("SERVICE_NOT_AVAILABLE_FOR_STAFF");
    }

    const duration = Number(durationMinutes);
    let subtotal;

    if (rule.durations) {
        subtotal = rule.durations[duration];
        if (subtotal === undefined) {
            throw new Error("UNSUPPORTED_DURATION");
        }
    } else {
        subtotal = rule.fixedPrice;
    }

    const discount = 0;
    const total = Math.round(subtotal * 100) / 100;

    return {
        serviceKey,
        staffKey,
        durationMinutes: Number.isFinite(duration) ? duration : null,
        subtotal,
        discount,
        total,
        currency: "GBP"
    };
}