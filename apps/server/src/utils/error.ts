export class AppError extends Error {
    statusCode : number;

    constructor(
        message : string,
        statusCode = 500,
    ){
        super(message);
        this.statusCode = statusCode;
    }
}

export class UnauthorizedError extends AppError{
    constructor(
        message = "Unauthorized",
    ){
        super(message, 401);
    }
}

export class ForbiddenError extends AppError{
    constructor(
        message = "Forbidden",
    ){
        super(message, 403);
    }
}

export class BadRequestError extends AppError{
    constructor(
        message = "Bad Request"
    ){
        super(message, 400);
    }
}

export class NotFoundError extends AppError{
    constructor(
        message = "Not Found"
    ){
        super(message, 404);
    }
}

export class BadGatewayError extends AppError{
    constructor(
        message = "Bad Gateway"
    ){
        super(message, 502);
    }
}

export class ServiceUnavailableError extends AppError{
    constructor(
        message = "Service Unavailable"
    ){
        super(message, 503);
    }
}

export class ConflictError extends AppError{
    constructor(
        message = "Conflict",
    ){
        super(message, 409);
    }
}
