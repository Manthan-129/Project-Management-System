require('dotenv').config();
const mongoose = require('mongoose');

const connectDB= async ()=>{
    try{
        const mongoUri = process.env.MONGO_URL || process.env.MONGO_URI;
        if (!mongoUri) {
            throw new Error('MongoDB connection string (MONGO_URL or MONGO_URI) is missing in environment variables.');
        }
        await mongoose.connect(mongoUri, {
            maxPoolSize: 10,
            socketTimeoutMS: 45000,
            connectTimeoutMS: 10000,
        });
        mongoose.connection.on('error', (err) => {
            console.error(JSON.stringify({
                level: 'error',
                event: 'mongodb_connection_error',
                errorName: err?.name || 'Error',
                errorCode: err?.code,
            }));
        });
        mongoose.connection.on('disconnected', () => {
            console.warn(JSON.stringify({ level: 'warn', event: 'mongodb_disconnected' }));
        });
        console.log(JSON.stringify({ level: 'info', event: 'mongodb_connected' }));
    }catch(error){
        console.error(JSON.stringify({
            level: 'fatal',
            event: 'mongodb_connection_failed',
            errorName: error?.name || 'Error',
            errorCode: error?.code,
        }));
        throw error;
    }
}

module.exports= {connectDB};