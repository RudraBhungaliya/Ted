export const API_PREFIX = "api/v1";

export const REDIS_CHANNELS = {
    SESSION_EVENTS : "session-events",
    AI_STREAM : "ai-stream",
}

export const REDIS_KEYS = {

    SESSION: "session",

};

export const SESSION_TYPES = {
    INTERVIEW  : "INTERVIEW",
    MEETING : "MEETING",
    PRACTISE : "PRACTISE",
} as const;