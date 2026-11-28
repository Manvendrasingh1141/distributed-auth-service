import dotenv from "dotenv";
dotenv.config();


if(!process.env.PORT){
    throw new Error("PORT is not defined in the environment variables");
}

if(!process.env.REDIS_URL){
    throw new Error("REDIS_URL is not defined in the environment variables");
}

if(!process.env.POSTGRES_URL){
    throw new Error("POSTGRES_URL is not defined in the environment variables");
}

if(!process.env.JWT_SECRET){
    throw new Error("JWT_SECRET is not defined in the environment variables")
}

const config = {
    PORT: process.env.PORT || 3001,
    REDIS_URL: process.env.REDIS_URL || "redis://localhost:6379",
    POSTGRES_URL: process.env.POSTGRES_URL,
    JWT_SECRET : process.env.JWT_SECRET || 'JKgsb4G17GHtMIIm9OjYFTE5bfmaKQZfdUEy57gGRlQ',
    OTP_PEPPER: process.env.OTP_PEPPER || '7390f30c8aa369526027617c396fbcec00932bf41391a8305c6f9dfa532d2c48',
    OTP_ENCRYPTION_KEY: process.env.OTP_ENCRYPTION_KEY || 'sXh2r6lgE50OmCOSoJixauAF1WltgBvFBqOKRq+2xzM=',
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_PORT: Number(process.env.SMTP_PORT || 587),
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASSWORD: process.env.SMTP_PASSWORD,
    MAIL_FROM: process.env.MAIL_FROM
}
export default config;