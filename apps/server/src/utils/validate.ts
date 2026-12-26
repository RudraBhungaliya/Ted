import type { ZodType } from "zod";
import { BadRequestError } from "./error.js";

export function validateSchema<T>(// generic
    schema : ZodType<T>,
    data : unknown,
){
    const result = schema.safeParse(data);

    if (!result.success) {
        throw new BadRequestError(
            result.error.issues
                .map((issue) => {
                    const path = issue.path.join(".");
                    return path ? `${path}: ${issue.message}` : issue.message;
                })
                .join("; "),
        );
    }

    return result.data;
}
