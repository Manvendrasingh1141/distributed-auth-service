import app from "./src/app.js";
import config from "./src/configs/env.js";
import pool from "./src/configs/postgres.js";

// Test PostgreSQL connection without holding a client out of the pool.
pool.query("SELECT 1")
  .then(() => {
    console.log("Connected to PostgreSQL!");
  })
  .catch((err) => {
    console.error("PostgreSQL connection error:", err);
  }); 

app.listen(config.PORT, () => {
  console.log(`Server is running on port ${config.PORT}`);
});