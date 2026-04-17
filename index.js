import express from "express";
import cors from "cors";
import pg from "pg";
import { v7 as uuidv7 } from "uuid";

const { Pool } = pg;
const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors({ origin: "*" }));
app.use(express.json());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false,
});

function error(res, status, message) {
  return res.status(status).json({ status: "error", message });
}

function external502(res, externalApi) {
  return res.status(502).json({
    status: "502",
    message: `${externalApi} returned an invalid response`,
  });
}

function ageGroup(age) {
  if (age <= 12) return "child";
  if (age <= 19) return "teenager";
  if (age <= 59) return "adult";
  return "senior";
}

async function fetchJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

function normalizeName(name) {
  return String(name).trim().toLowerCase();
}

app.post("/api/profiles", async (req, res) => {
  try {
    const { name } = req.body ?? {};
    if (name === undefined || name === null || (typeof name === "string" && name.trim() === "")) {
      return error(res, 400, "Missing or empty name");
    }
    if (typeof name !== "string") {
      return error(res, 422, "Invalid type");
    }

    const key = normalizeName(name);

    const existing = await pool.query(
      `SELECT * FROM profiles WHERE LOWER(name) = $1`,
      [key]
    );
    if (existing.rows.length) {
      const row = existing.rows[0];
      return res.status(200).json({
        status: "success",
        message: "Profile already exists",
        data: mapRow(row),
      });
    }

    const [genderize, agify, nationalize] = await Promise.all([
      fetchJson(`https://api.genderize.io?name=${encodeURIComponent(key)}`),
      fetchJson(`https://api.agify.io?name=${encodeURIComponent(key)}`),
      fetchJson(`https://api.nationalize.io?name=${encodeURIComponent(key)}`),
    ]);

    if (genderize.gender == null || genderize.count === 0) {
      return external502(res, "Genderize");
    }
    if (agify.age == null) {
      return external502(res, "Agify");
    }
    if (!nationalize.country || !nationalize.country.length) {
      return external502(res, "Nationalize");
    }

    const top = [...nationalize.country].sort((a, b) => b.probability - a.probability)[0];

    const row = {
      id: uuidv7(),
      name: key,
      gender: genderize.gender,
      gender_probability: genderize.probability,
      sample_size: genderize.count,
      age: agify.age,
      age_group: ageGroup(agify.age),
      country_id: top.country_id,
      country_probability: top.probability,
      created_at: new Date(),
    };

    const ins = await pool.query(
      `INSERT INTO profiles (
        id, name, gender, gender_probability, sample_size, age, age_group, country_id, country_probability, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      RETURNING *`,
      [
        row.id,
        row.name,
        row.gender,
        row.gender_probability,
        row.sample_size,
        row.age,
        row.age_group,
        row.country_id,
        row.country_probability,
        row.created_at,
      ]
    );

    return res.status(201).json({ status: "success", data: mapRow(ins.rows[0]) });
  } catch (e) {
    console.error(e);
    return error(res, 500, "Internal server error");
  }
});

app.get("/api/profiles/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const r = await pool.query(`SELECT * FROM profiles WHERE id = $1`, [id]);
    if (!r.rows.length) return error(res, 404, "Profile not found");
    return res.status(200).json({ status: "success", data: mapRow(r.rows[0]) });
  } catch (e) {
    console.error(e);
    return error(res, 500, "Internal server error");
  }
});

app.get("/api/profiles", async (req, res) => {
  try {
    const { gender, country_id, age_group } = req.query;
    const where = [];
    const params = [];
    let i = 1;

    if (gender !== undefined) {
      where.push(`LOWER(gender) = LOWER($${i++})`);
      params.push(String(gender));
    }
    if (country_id !== undefined) {
      where.push(`LOWER(country_id) = LOWER($${i++})`);
      params.push(String(country_id));
    }
    if (age_group !== undefined) {
      where.push(`LOWER(age_group) = LOWER($${i++})`);
      params.push(String(age_group));
    }

    const sql =
      `SELECT id, name, gender, age, age_group, country_id FROM profiles` +
      (where.length ? ` WHERE ` + where.join(" AND ") : "") +
      ` ORDER BY created_at DESC`;

    const r = await pool.query(sql, params);
    return res.status(200).json({
      status: "success",
      count: r.rows.length,
      data: r.rows,
    });
  } catch (e) {
    console.error(e);
    return error(res, 500, "Internal server error");
  }
});

app.delete("/api/profiles/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const r = await pool.query(`DELETE FROM profiles WHERE id = $1`, [id]);
    if (r.rowCount === 0) return error(res, 404, "Profile not found");
    return res.status(204).send();
  } catch (e) {
    console.error(e);
    return error(res, 500, "Internal server error");
  }
});

function mapRow(row) {
  return {
    id: row.id,
    name: row.name,
    gender: row.gender,
    gender_probability: row.gender_probability,
    sample_size: row.sample_size,
    age: row.age,
    age_group: row.age_group,
    country_id: row.country_id,
    country_probability: row.country_probability,
    created_at: new Date(row.created_at).toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
}

app.listen(PORT, () => console.log(`Listening on ${PORT}`));