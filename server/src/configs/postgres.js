import config from "./env.js";
import { Pool } from "pg";

const pool = new Pool({
  connectionString: config.POSTGRES_URL,
  "ssl-mode": {
    rejectUnauthorized: false,
  },
});

export default pool;