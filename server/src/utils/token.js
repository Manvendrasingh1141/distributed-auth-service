import jwt from 'jsonwebtoken';
import config from "../configs/env.js";

export const token = async(data,options)=>{
    const token = await jwt.sign(
        data,
        config.JWT_SECRET, 
        options 
    );
    return token;
}