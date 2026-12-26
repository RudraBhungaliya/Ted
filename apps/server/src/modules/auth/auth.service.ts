import {
    createUser,
    findUserByEmail,
    findUserByGoogleId,
    linkGoogleAccount,
} from "./auth.repository.js";

import {
    hashPassword,
    comparePassword,
} from "../../lib/hash.js";

import {
    generateAccessToken,
    generateRefreshToken,
} from "../../lib/jwt.js";

import {
    BadRequestError,
    UnauthorizedError,
} from "../../utils/error.js";

type UserRecord = Awaited<ReturnType<typeof createUser>>;

/** Tokens plus the user fields that are safe to send to a client. */
function buildAuthResult(user : UserRecord){
    const claims = {
        userId : user.id,
        email : user.email,
    };

    return {
        accessToken : generateAccessToken(claims),
        refreshToken : generateRefreshToken(claims),
        user : {
            id : user.id,
            email : user.email,
            fullName : user.fullName,
            createdAt : user.createdAt,
        },
    };
}

type SignupData = {
    name : string;
    email : string;
    password : string;
};

type LoginData = {
    email : string;
    password : string;
};

export async function signup(
    data : SignupData,
){
    const existingUser = await findUserByEmail(data.email);

    if(existingUser){
        throw new BadRequestError("Email already in use");
    }

    const hashedPassword = await hashPassword(data.password);

    const user = await createUser({
        fullName : data.name,
        email : data.email,
        password : hashedPassword,
    });

    return buildAuthResult(user);
}

export async function login(
    data : LoginData,
){
    const user = await findUserByEmail(data.email);

    if(!user){
        throw new UnauthorizedError("Invalid email or password");
    }

    // Google-only users might not have a password set
    if (!user.password) {
        throw new UnauthorizedError("Please log in with Google for this account");
    }

    const validPassword = await comparePassword(
        data.password,
        user.password,
    );

    if(!validPassword){
        throw new UnauthorizedError("Invalid email or password");
    }

    return buildAuthResult(user);
}

export async function loginOrSignupWithGoogle(profile: {
    sub: string;
    name: string;
    email: string;
}) {
    let user = await findUserByGoogleId(profile.sub);

    if (!user) {
        const existing = await findUserByEmail(profile.email);

        user = existing
            ? await linkGoogleAccount(existing.id, profile.sub)
            : await createUser({
                fullName: profile.name,
                email: profile.email,
                googleId: profile.sub,
            });
    }

    return buildAuthResult(user);
}
