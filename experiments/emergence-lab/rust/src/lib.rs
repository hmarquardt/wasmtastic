//! WT-005 Emergence Lab — deterministic artificial-life simulation core.
//! Compiled to wasm32-unknown-unknown (Rust std, no external crates).
//! Model: toroidal 2D world, regenerating depletable food grid, organisms with
//! energy budgets, 16-direction chemotaxis sensing, heritable traits and mutation.
//! This is a simplified computational model, not a validated biological simulation.

use std::f32::consts::TAU;

const ABI_VERSION: i32 = 1;
const MAX_POP_HARD: usize = 2048;
const MAX_EVENTS: usize = 8;
const MAX_GRID: usize = 128;
const MIN_GRID: usize = 8;

const FOOD_CAP: f32 = 1.0;
const CONSUME_RATE: f32 = 0.15;
const FOOD_ENERGY: f32 = 4.5;
const BASAL_COST: f32 = 0.035;
const MOVE_COST: f32 = 0.028;
const SENSE_COST: f32 = 0.000016;
const REPRO_COST: f32 = 4.0;
const REPRO_BASE: f32 = 52.0;
const REPRO_TRAIT: f32 = 38.0;
const REPRO_SHARE_BASE: f32 = 0.30;
const REPRO_SHARE_TRAIT: f32 = 0.25;
const MATURITY_AGE: u32 = 30;
const REPRO_COOLDOWN: u16 = 25;
const MAX_ENERGY: f32 = 160.0;
const START_ENERGY: f32 = 30.0;
const SENSE_DIRS: usize = 16;

const SPEED_MIN: f32 = 0.15;
const SPEED_MAX: f32 = 3.0;
const SENSE_MIN: f32 = 0.0;
const SENSE_MAX: f32 = 140.0;
const METAB_MIN: f32 = 0.35;
const METAB_MAX: f32 = 2.2;
const REPRO_MIN: f32 = 0.0;
const REPRO_MAX: f32 = 1.0;

#[derive(Clone, Copy, Default)]
struct Event {
    at_step: u32,
    resource_mult: f32,
    regen_mult: f32,
    applied: bool,
}

#[derive(Clone, Copy)]
struct Pcg {
    state: u64,
    inc: u64,
}

impl Pcg {
    fn new(seed: u32) -> Self {
        let mut r = Pcg { state: 0, inc: (0xda3e39cb94b95bdbu64 << 1) | 1 };
        r.next_u32();
        r.state = r.state.wrapping_add(seed as u64);
        r.next_u32();
        r
    }
    #[inline]
    fn next_u32(&mut self) -> u32 {
        let old = self.state;
        self.state = old.wrapping_mul(6364136223846793005).wrapping_add(self.inc);
        let xorshifted = (((old >> 18) ^ old) >> 27) as u32;
        let rot = (old >> 59) as u32;
        xorshifted.rotate_right(rot)
    }
    #[inline]
    fn next_f32(&mut self) -> f32 {
        ((self.next_u32() >> 8) as f32) * (1.0 / 16777216.0)
    }
}

struct Sim {
    grid_dim: i32,
    world_size: f32,
    cell_size: f32,
    distribution: i32,
    initial_pop: i32,
    max_pop: usize,
    lifespan: u32,
    mutation_rate: f32,
    mutation_mag: f32,
    initial_food: f32,
    regen_rate: f32,
    variability: f32,
    food: Vec<f32>,
    fertility: Vec<f32>,
    food_total: f32,
    rng: Pcg,
    step_count: u32,
    births_total: u32,
    deaths_total: u32,
    starvation_deaths: u32,
    age_deaths: u32,
    next_id: u32,
    ramp_enabled: bool,
    ramp_start: u32,
    ramp_end: u32,
    ramp_to: f32,
    permanent_regen_mult: f32,
    events: [Event; MAX_EVENTS],
    event_count: usize,
    dir_cos: [f32; SENSE_DIRS],
    dir_sin: [f32; SENSE_DIRS],
    // Structure of arrays for organisms (capacity = max_pop, length = count).
    x: Vec<f32>,
    y: Vec<f32>,
    heading: Vec<f32>,
    energy: Vec<f32>,
    speed: Vec<f32>,
    sense: Vec<f32>,
    metabolism: Vec<f32>,
    repro: Vec<f32>,
    ids: Vec<u32>,
    lineage: Vec<u32>,
    generation: Vec<u32>,
    age: Vec<u32>,
    cooldown: Vec<u16>,
}

impl Sim {
    const fn new() -> Self {
        Sim {
            grid_dim: 0,
            world_size: 0.0,
            cell_size: 0.0,
            distribution: 0,
            initial_pop: 0,
            max_pop: 0,
            lifespan: 0,
            mutation_rate: 0.0,
            mutation_mag: 0.0,
            initial_food: 0.0,
            regen_rate: 0.0,
            variability: 0.0,
            food: Vec::new(),
            fertility: Vec::new(),
            food_total: 0.0,
            rng: Pcg { state: 0, inc: 1 },
            step_count: 0,
            births_total: 0,
            deaths_total: 0,
            starvation_deaths: 0,
            age_deaths: 0,
            next_id: 1,
            ramp_enabled: false,
            ramp_start: 0,
            ramp_end: 0,
            ramp_to: 1.0,
            permanent_regen_mult: 1.0,
            events: [Event { at_step: 0, resource_mult: 1.0, regen_mult: 1.0, applied: false }; MAX_EVENTS],
            event_count: 0,
            dir_cos: [1.0; SENSE_DIRS],
            dir_sin: [0.0; SENSE_DIRS],
            x: Vec::new(),
            y: Vec::new(),
            heading: Vec::new(),
            energy: Vec::new(),
            speed: Vec::new(),
            sense: Vec::new(),
            metabolism: Vec::new(),
            repro: Vec::new(),
            ids: Vec::new(),
            lineage: Vec::new(),
            generation: Vec::new(),
            age: Vec::new(),
            cooldown: Vec::new(),
        }
    }

    #[inline]
    fn count(&self) -> usize {
        self.x.len()
    }

    #[inline]
    fn wrap(v: f32, size: f32) -> f32 {
        let mut r = v % size;
        if r < 0.0 {
            r += size;
        }
        r
    }

    #[inline]
    fn clamp_trait(v: f32, lo: f32, hi: f32) -> f32 {
        if v < lo { lo } else if v > hi { hi } else { v }
    }

    #[inline]
    fn cell_index(&self, cx: i32, cy: i32) -> usize {
        let g = self.grid_dim;
        let wx = ((cx % g) + g) % g;
        let wy = ((cy % g) + g) % g;
        (wy as usize) * (g as usize) + (wx as usize)
    }

    fn build_fertility(&mut self, seed: u32) {
        let g = self.grid_dim as usize;
        let total = g * g;
        self.fertility = vec![0.0; total];
        self.food = vec![0.0; total];
        let ws = self.world_size;
        match self.distribution {
            0 => {
                for f in self.fertility.iter_mut() {
                    *f = 1.0;
                }
            }
            1 => {
                // Deterministic cluster of 5 soft resource patches.
                let mut rng = Pcg::new(seed ^ 0x9e3779b9);
                let mut patches: Vec<(f32, f32, f32)> = Vec::with_capacity(5);
                for _ in 0..5 {
                    let cx = rng.next_f32() * ws;
                    let cy = rng.next_f32() * ws;
                    let radius = ws * (0.10 + 0.10 * rng.next_f32());
                    patches.push((cx, cy, radius));
                }
                let cell = self.cell_size;
                for gy in 0..g {
                    for gx in 0..g {
                        let px = (gx as f32 + 0.5) * cell;
                        let py = (gy as f32 + 0.5) * cell;
                        let mut best = 0.0f32;
                        for &(cx, cy, radius) in patches.iter() {
                            let mut dx = (px - cx).abs();
                            let mut dy = (py - cy).abs();
                            if dx > ws * 0.5 { dx = ws - dx; }
                            if dy > ws * 0.5 { dy = ws - dy; }
                            let d = (dx * dx + dy * dy).sqrt();
                            let val = if d <= radius * 0.60 {
                                1.0
                            } else if d < radius {
                                0.45 + 0.55 * (1.0 - (d - radius * 0.60) / (radius * 0.40))
                            } else {
                                0.0
                            };
                            if val > best { best = val; }
                        }
                        self.fertility[gy * g + gx] = best;
                    }
                }
            }
            _ => {
                // Three separated islands (fractions of habitat size).
                let islands = [
                    (0.23f32, 0.28f32, 0.23f32),
                    (0.74, 0.25, 0.21),
                    (0.50, 0.77, 0.24),
                ];
                let cell = self.cell_size;
                for gy in 0..g {
                    for gx in 0..g {
                        let px = (gx as f32 + 0.5) * cell;
                        let py = (gy as f32 + 0.5) * cell;
                        let mut best = 0.0f32;
                        for &(fx, fy, fr) in islands.iter() {
                            let cx = fx * ws;
                            let cy = fy * ws;
                            let radius = fr * ws;
                            let mut dx = (px - cx).abs();
                            let mut dy = (py - cy).abs();
                            if dx > ws * 0.5 { dx = ws - dx; }
                            if dy > ws * 0.5 { dy = ws - dy; }
                            let d = (dx * dx + dy * dy).sqrt();
                            let val = if d <= radius * 0.80 {
                                1.0
                            } else if d < radius {
                                0.9 * (1.0 - (d - radius * 0.80) / (radius * 0.20))
                            } else {
                                0.0
                            };
                            if val > best { best = val; }
                        }
                        self.fertility[gy * g + gx] = best;
                    }
                }
            }
        }
        let mut total_food = 0.0f32;
        for i in 0..total {
            let f = (self.initial_food * FOOD_CAP * self.fertility[i]).clamp(0.0, FOOD_CAP);
            self.food[i] = f;
            total_food += f;
        }
        self.food_total = total_food;
    }

    fn spawn_position(&mut self) -> (f32, f32) {
        let ws = self.world_size;
        if self.distribution == 0 {
            return (self.rng.next_f32() * ws, self.rng.next_f32() * ws);
        }
        let g = self.grid_dim;
        for _ in 0..80 {
            let gx = (self.rng.next_f32() * g as f32) as i32 % g;
            let gy = (self.rng.next_f32() * g as f32) as i32 % g;
            let idx = self.cell_index(gx, gy);
            if self.fertility[idx] > 0.35 {
                let cell = self.cell_size;
                return (
                    (gx as f32 + self.rng.next_f32()) * cell,
                    (gy as f32 + self.rng.next_f32()) * cell,
                );
            }
        }
        (self.rng.next_f32() * ws, self.rng.next_f32() * ws)
    }

    fn push_organism(
        &mut self,
        x: f32,
        y: f32,
        heading: f32,
        energy: f32,
        speed: f32,
        sense: f32,
        metabolism: f32,
        repro: f32,
        lineage: u32,
        generation: u32,
        age: u32,
        cooldown: u16,
    ) {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        self.x.push(x);
        self.y.push(y);
        self.heading.push(heading);
        self.energy.push(energy);
        self.speed.push(speed);
        self.sense.push(sense);
        self.metabolism.push(metabolism);
        self.repro.push(repro);
        self.ids.push(id);
        self.lineage.push(lineage);
        self.generation.push(generation);
        self.age.push(age);
        self.cooldown.push(cooldown);
    }

    fn remove_swap(&mut self, i: usize) {
        let last = self.x.len() - 1;
        if i != last {
            self.x[i] = self.x[last];
            self.y[i] = self.y[last];
            self.heading[i] = self.heading[last];
            self.energy[i] = self.energy[last];
            self.speed[i] = self.speed[last];
            self.sense[i] = self.sense[last];
            self.metabolism[i] = self.metabolism[last];
            self.repro[i] = self.repro[last];
            self.ids[i] = self.ids[last];
            self.lineage[i] = self.lineage[last];
            self.generation[i] = self.generation[last];
            self.age[i] = self.age[last];
            self.cooldown[i] = self.cooldown[last];
        }
        self.x.pop();
        self.y.pop();
        self.heading.pop();
        self.energy.pop();
        self.speed.pop();
        self.sense.pop();
        self.metabolism.pop();
        self.repro.pop();
        self.ids.pop();
        self.lineage.pop();
        self.generation.pop();
        self.age.pop();
        self.cooldown.pop();
    }

    fn regen_multiplier(&self) -> f32 {
        let mut ramp = 1.0f32;
        if self.ramp_enabled {
            if self.step_count >= self.ramp_end {
                ramp = self.ramp_to;
            } else if self.step_count >= self.ramp_start && self.ramp_end > self.ramp_start {
                let t = (self.step_count - self.ramp_start) as f32 / (self.ramp_end - self.ramp_start) as f32;
                ramp = 1.0 + (self.ramp_to - 1.0) * t;
            }
        }
        (ramp * self.permanent_regen_mult).max(0.0)
    }

    fn step_once(&mut self) {
        self.step_count = self.step_count.wrapping_add(1);
        // Environmental shock events apply at the start of their step.
        for i in 0..self.event_count {
            if !self.events[i].applied && self.step_count >= self.events[i].at_step {
                let rm = self.events[i].resource_mult.max(0.0);
                for f in self.food.iter_mut() {
                    *f *= rm;
                }
                self.food_total *= rm;
                self.permanent_regen_mult *= self.events[i].regen_mult.max(0.0);
                self.events[i].applied = true;
            }
        }
        let regen_total = self.regen_rate * self.regen_multiplier();
        let g = self.grid_dim;
        if regen_total > 0.0 {
            let cell = self.cell_size;
            let phase = self.step_count as f32 * 0.013;
            for gy in 0..g {
                let row = (gy as usize) * (g as usize);
                let py = gy as f32 * 0.31;
                for gx in 0..g {
                    let idx = row + (gx as usize);
                    let fert = self.fertility[idx];
                    if fert <= 0.0 {
                        continue;
                    }
                    let wave = 1.0 + self.variability * 0.55 * (phase + gx as f32 * 0.7 + py + cell * 0.0).sin();
                    let add = regen_total * fert * wave.max(0.0);
                    let old = self.food[idx];
                    let new = (old + add).min(FOOD_CAP);
                    if new > old {
                        self.food[idx] = new;
                        self.food_total += new - old;
                    }
                }
            }
        }

        let start_count = self.count();
        let max_pop = self.max_pop;
        let ws = self.world_size;
        let cell_size = self.cell_size;
        let lifespan = self.lifespan;
        for i in 0..start_count {
            let mut x = self.x[i];
            let mut y = self.y[i];
            let mut energy = self.energy[i];
            let speed = self.speed[i];
            let sense = self.sense[i];
            let metabolism = self.metabolism[i];
            let repro = self.repro[i];
            let mut heading = self.heading[i];
            let lineage = self.lineage[i];
            let generation = self.generation[i];
            let mut age = self.age[i];
            let mut cooldown = self.cooldown[i];

            // Sensing: sample 16 directions at two distances (cheap directional chemotaxis).
            let mut target: Option<f32> = None;
            if sense > 0.0 {
                let mut best_score = 0.0f32;
                let radii = [sense * 0.55, sense];
                for (ri, &radius) in radii.iter().enumerate() {
                    let weight = if ri == 0 { 1.35 } else { 1.0 };
                    for k in 0..SENSE_DIRS {
                        let sx = Self::wrap(x + self.dir_cos[k] * radius, ws);
                        let sy = Self::wrap(y + self.dir_sin[k] * radius, ws);
                        let cx = (sx / cell_size).floor() as i32;
                        let cy = (sy / cell_size).floor() as i32;
                        let idx = self.cell_index(cx, cy);
                        let food_here = self.food[idx];
                        if food_here > 0.03 {
                            let score = (food_here * weight) / (radius + cell_size);
                            if score > best_score {
                                best_score = score;
                                target = Some(k as f32 * (TAU / SENSE_DIRS as f32));
                            }
                        }
                    }
                }
            }
            if let Some(target_angle) = target {
                let mut delta = target_angle - heading;
                while delta > std::f32::consts::PI { delta -= TAU; }
                while delta < -std::f32::consts::PI { delta += TAU; }
                let max_turn = 0.16;
                heading += delta.clamp(-max_turn, max_turn);
            } else {
                heading += (self.rng.next_f32() * 2.0 - 1.0) * 0.45;
            }

            let (sh, ch) = heading.sin_cos();
            x = Self::wrap(x + ch * speed, ws);
            y = Self::wrap(y + sh * speed, ws);

            // Eat from the cell under the new position.
            let cx = (x / cell_size).floor() as i32;
            let cy = (y / cell_size).floor() as i32;
            let idx = self.cell_index(cx, cy);
            let eat = self.food[idx].min(CONSUME_RATE);
            if eat > 0.0 {
                self.food[idx] -= eat;
                self.food_total -= eat;
                let gain_factor = 0.5 + 0.5 * metabolism;
                energy += eat * FOOD_ENERGY * gain_factor;
                if energy > MAX_ENERGY {
                    energy = MAX_ENERGY;
                }
            }

            // Metabolic costs: speed^2 and sense^2 trade-offs, scaled by metabolism.
            let cost_factor = 0.5 + 0.5 * metabolism;
            let cost = (BASAL_COST + MOVE_COST * speed * speed + SENSE_COST * sense * sense) * cost_factor;
            energy -= cost;
            age = age.saturating_add(1);
            if cooldown > 0 {
                cooldown -= 1;
            }

            // Reproduction: threshold & offspring investment depend on inherited strategy.
            let threshold = REPRO_BASE + REPRO_TRAIT * repro;
            if age >= MATURITY_AGE && cooldown == 0 && energy >= threshold && self.count() < max_pop {
                let share_frac = REPRO_SHARE_BASE + REPRO_SHARE_TRAIT * repro;
                let share = energy * share_frac;
                let after = energy - share - REPRO_COST;
                if after > 0.0 {
                    energy = after;
                    cooldown = REPRO_COOLDOWN;
                    let mut c_speed = speed;
                    let mut c_sense = sense;
                    let mut c_metab = metabolism;
                    let mut c_repro = repro;
                    if self.rng.next_f32() < self.mutation_rate {
                        c_speed += (self.rng.next_f32() * 2.0 - 1.0) * self.mutation_mag * (SPEED_MAX - SPEED_MIN);
                    }
                    if self.rng.next_f32() < self.mutation_rate {
                        c_sense += (self.rng.next_f32() * 2.0 - 1.0) * self.mutation_mag * (SENSE_MAX - SENSE_MIN);
                    }
                    if self.rng.next_f32() < self.mutation_rate {
                        c_metab += (self.rng.next_f32() * 2.0 - 1.0) * self.mutation_mag * (METAB_MAX - METAB_MIN);
                    }
                    if self.rng.next_f32() < self.mutation_rate {
                        c_repro += (self.rng.next_f32() * 2.0 - 1.0) * self.mutation_mag * (REPRO_MAX - REPRO_MIN);
                    }
                    c_speed = Self::clamp_trait(c_speed, SPEED_MIN, SPEED_MAX);
                    c_sense = Self::clamp_trait(c_sense, SENSE_MIN, SENSE_MAX);
                    c_metab = Self::clamp_trait(c_metab, METAB_MIN, METAB_MAX);
                    c_repro = Self::clamp_trait(c_repro, REPRO_MIN, REPRO_MAX);
                    let px = Self::wrap(x + (self.rng.next_f32() * 2.0 - 1.0) * 5.0, ws);
                    let py = Self::wrap(y + (self.rng.next_f32() * 2.0 - 1.0) * 5.0, ws);
                    let child_heading = self.rng.next_f32() * TAU;
                    self.push_organism(px, py, child_heading, share, c_speed, c_sense, c_metab, c_repro, lineage, generation + 1, 0, 0);
                    self.births_total = self.births_total.wrapping_add(1);
                }
            }

            // Write back parent (may be dead; death sweep below handles it).
            self.x[i] = x;
            self.y[i] = y;
            self.heading[i] = heading;
            self.energy[i] = energy;
            self.age[i] = age;
            self.cooldown[i] = cooldown;
            self.generation[i] = generation;
            let _ = lifespan;
        }

        // Remove dead organisms (starvation or old age) with deterministic swap-remove sweep.
        let mut i = self.count();
        while i > 0 {
            i -= 1;
            let e = self.energy[i];
            let a = self.age[i];
            if e <= 0.0 || a > lifespan {
                if e <= 0.0 {
                    self.starvation_deaths = self.starvation_deaths.wrapping_add(1);
                } else {
                    self.age_deaths = self.age_deaths.wrapping_add(1);
                }
                self.deaths_total = self.deaths_total.wrapping_add(1);
                self.remove_swap(i);
            }
        }
    }

    fn state_hash(&self) -> u32 {
        let mut h: u32 = 2166136261;
        fn mix(h: &mut u32, v: u32) {
            *h ^= v;
            *h = h.wrapping_mul(16777619);
        }
        mix(&mut h, self.step_count);
        mix(&mut h, self.count() as u32);
        mix(&mut h, self.births_total);
        mix(&mut h, self.deaths_total);
        mix(&mut h, self.food_total.to_bits());
        for f in self.food.iter() {
            mix(&mut h, f.to_bits());
        }
        for i in 0..self.count() {
            mix(&mut h, self.x[i].to_bits());
            mix(&mut h, self.y[i].to_bits());
            mix(&mut h, self.heading[i].to_bits());
            mix(&mut h, self.energy[i].to_bits());
            mix(&mut h, self.speed[i].to_bits());
            mix(&mut h, self.sense[i].to_bits());
            mix(&mut h, self.metabolism[i].to_bits());
            mix(&mut h, self.repro[i].to_bits());
            mix(&mut h, self.ids[i]);
            mix(&mut h, self.lineage[i]);
            mix(&mut h, self.generation[i]);
            mix(&mut h, self.age[i]);
        }
        h
    }
}

static mut SIM: Sim = Sim::new();

#[inline]
fn sim() -> &'static mut Sim {
    unsafe { &mut *std::ptr::addr_of_mut!(SIM) }
}

#[no_mangle]
pub extern "C" fn abi_version() -> i32 {
    ABI_VERSION
}

#[no_mangle]
pub extern "C" fn init_sim(
    seed: u32,
    world_size: f32,
    grid_dim: i32,
    initial_pop: i32,
    max_pop: i32,
    initial_food: f32,
    regen_rate: f32,
    variability: f32,
    distribution: i32,
    mutation_rate: f32,
    mutation_mag: f32,
    lifespan: u32,
    speed_mean: f32,
    speed_spread: f32,
    sense_mean: f32,
    sense_spread: f32,
    metabolism_mean: f32,
    metabolism_spread: f32,
    repro_mean: f32,
    repro_spread: f32,
) -> i32 {
    if !(world_size >= 64.0 && world_size <= 4096.0 && world_size.is_finite()) { return -1; }
    if grid_dim < MIN_GRID as i32 || grid_dim > MAX_GRID as i32 { return -1; }
    if max_pop < 1 || max_pop as usize > MAX_POP_HARD { return -1; }
    if initial_pop < 0 || initial_pop > max_pop { return -1; }
    if !(initial_food >= 0.0 && initial_food <= 1.0) { return -1; }
    if !(regen_rate >= 0.0 && regen_rate <= 1.0) { return -1; }
    if !(variability >= 0.0 && variability <= 1.0) { return -1; }
    if !(0..=2).contains(&distribution) { return -1; }
    if !(mutation_rate >= 0.0 && mutation_rate <= 1.0) { return -1; }
    if !(mutation_mag >= 0.0 && mutation_mag <= 1.0) { return -1; }
    if lifespan < 1 || lifespan > 1_000_000 { return -1; }
    let traits = [
        speed_mean, speed_spread, sense_mean, sense_spread,
        metabolism_mean, metabolism_spread, repro_mean, repro_spread,
    ];
    if traits.iter().any(|v| !v.is_finite() || *v < 0.0) { return -1; }

    let s = sim();
    *s = Sim::new();
    let g = grid_dim as usize;
    s.grid_dim = grid_dim;
    s.world_size = world_size;
    s.cell_size = world_size / grid_dim as f32;
    s.distribution = distribution;
    s.initial_pop = initial_pop;
    s.max_pop = max_pop as usize;
    s.lifespan = lifespan;
    s.mutation_rate = mutation_rate;
    s.mutation_mag = mutation_mag;
    s.initial_food = initial_food;
    s.regen_rate = regen_rate;
    s.variability = variability;
    s.rng = Pcg::new(seed);
    s.next_id = 1;
    for k in 0..SENSE_DIRS {
        let angle = k as f32 * (TAU / SENSE_DIRS as f32);
        let (sn, cs) = angle.sin_cos();
        s.dir_sin[k] = sn;
        s.dir_cos[k] = cs;
    }
    // Reserve organism arrays so pointers stay stable up to max_pop.
    s.x.reserve(max_pop as usize);
    s.y.reserve(max_pop as usize);
    s.heading.reserve(max_pop as usize);
    s.energy.reserve(max_pop as usize);
    s.speed.reserve(max_pop as usize);
    s.sense.reserve(max_pop as usize);
    s.metabolism.reserve(max_pop as usize);
    s.repro.reserve(max_pop as usize);
    s.ids.reserve(max_pop as usize);
    s.lineage.reserve(max_pop as usize);
    s.generation.reserve(max_pop as usize);
    s.age.reserve(max_pop as usize);
    s.cooldown.reserve(max_pop as usize);
    s.build_fertility(seed);

    // Initial organisms.
    let speed_lo = (speed_mean - speed_spread).max(SPEED_MIN);
    let speed_hi = (speed_mean + speed_spread).min(SPEED_MAX);
    let sense_lo = (sense_mean - sense_spread).max(SENSE_MIN);
    let sense_hi = (sense_mean + sense_spread).min(SENSE_MAX);
    let metab_lo = (metabolism_mean - metabolism_spread).max(METAB_MIN);
    let metab_hi = (metabolism_mean + metabolism_spread).min(METAB_MAX);
    let repro_lo = (repro_mean - repro_spread).max(REPRO_MIN);
    let repro_hi = (repro_mean + repro_spread).min(REPRO_MAX);
    for _ in 0..initial_pop {
        let (px, py) = s.spawn_position();
        let heading = s.rng.next_f32() * TAU;
        let energy = START_ENERGY + s.rng.next_f32() * 8.0;
        let speed = Sim::clamp_trait(speed_lo + s.rng.next_f32() * (speed_hi - speed_lo), SPEED_MIN, SPEED_MAX);
        let sense = Sim::clamp_trait(sense_lo + s.rng.next_f32() * (sense_hi - sense_lo), SENSE_MIN, SENSE_MAX);
        let metabolism = Sim::clamp_trait(metab_lo + s.rng.next_f32() * (metab_hi - metab_lo), METAB_MIN, METAB_MAX);
        let repro = Sim::clamp_trait(repro_lo + s.rng.next_f32() * (repro_hi - repro_lo), REPRO_MIN, REPRO_MAX);
        let lineage = s.next_id;
        s.push_organism(px, py, heading, energy, speed, sense, metabolism, repro, lineage, 0, 0, 0);
    }
    let _ = g;
    0
}

#[no_mangle]
pub extern "C" fn clear_events() {
    let s = sim();
    s.event_count = 0;
    for e in s.events.iter_mut() {
        *e = Event::default();
    }
}

#[no_mangle]
pub extern "C" fn add_event(at_step: u32, resource_mult: f32, regen_mult: f32) -> i32 {
    let s = sim();
    if s.event_count >= MAX_EVENTS || !resource_mult.is_finite() || !regen_mult.is_finite() || resource_mult < 0.0 || regen_mult < 0.0 {
        return 0;
    }
    s.events[s.event_count] = Event {
        at_step,
        resource_mult,
        regen_mult,
        applied: false,
    };
    s.event_count += 1;
    1
}

#[no_mangle]
pub extern "C" fn set_regen_ramp(start: u32, end: u32, to_multiplier: f32) {
    let s = sim();
    s.ramp_enabled = true;
    s.ramp_start = start.min(end);
    s.ramp_end = end.max(start);
    s.ramp_to = to_multiplier.max(0.0);
}

#[no_mangle]
pub extern "C" fn clear_regen_ramp() {
    let s = sim();
    s.ramp_enabled = false;
}

#[no_mangle]
pub extern "C" fn step() {
    sim().step_once();
}

#[no_mangle]
pub extern "C" fn step_n(n: u32) {
    let s = sim();
    for _ in 0..n {
        s.step_once();
    }
}

#[no_mangle]
pub extern "C" fn step_count() -> u32 { sim().step_count }
#[no_mangle]
pub extern "C" fn population() -> i32 { sim().count() as i32 }
#[no_mangle]
pub extern "C" fn births_total() -> u32 { sim().births_total }
#[no_mangle]
pub extern "C" fn deaths_total() -> u32 { sim().deaths_total }
#[no_mangle]
pub extern "C" fn starvation_deaths() -> u32 { sim().starvation_deaths }
#[no_mangle]
pub extern "C" fn age_deaths() -> u32 { sim().age_deaths }
#[no_mangle]
pub extern "C" fn food_total() -> f32 { sim().food_total }
#[no_mangle]
pub extern "C" fn grid_dim() -> i32 { sim().grid_dim }
#[no_mangle]
pub extern "C" fn world_size() -> f32 { sim().world_size }
#[no_mangle]
pub extern "C" fn food_ptr() -> *const f32 { sim().food.as_ptr() }
#[no_mangle]
pub extern "C" fn fertility_ptr() -> *const f32 { sim().fertility.as_ptr() }

#[no_mangle]
pub extern "C" fn org_x_ptr() -> *const f32 { sim().x.as_ptr() }
#[no_mangle]
pub extern "C" fn org_y_ptr() -> *const f32 { sim().y.as_ptr() }
#[no_mangle]
pub extern "C" fn org_heading_ptr() -> *const f32 { sim().heading.as_ptr() }
#[no_mangle]
pub extern "C" fn org_energy_ptr() -> *const f32 { sim().energy.as_ptr() }
#[no_mangle]
pub extern "C" fn org_speed_ptr() -> *const f32 { sim().speed.as_ptr() }
#[no_mangle]
pub extern "C" fn org_sense_ptr() -> *const f32 { sim().sense.as_ptr() }
#[no_mangle]
pub extern "C" fn org_metabolism_ptr() -> *const f32 { sim().metabolism.as_ptr() }
#[no_mangle]
pub extern "C" fn org_repro_ptr() -> *const f32 { sim().repro.as_ptr() }
#[no_mangle]
pub extern "C" fn org_id_ptr() -> *const u32 { sim().ids.as_ptr() }
#[no_mangle]
pub extern "C" fn org_lineage_ptr() -> *const u32 { sim().lineage.as_ptr() }
#[no_mangle]
pub extern "C" fn org_generation_ptr() -> *const u32 { sim().generation.as_ptr() }
#[no_mangle]
pub extern "C" fn org_age_ptr() -> *const u32 { sim().age.as_ptr() }

#[no_mangle]
pub extern "C" fn state_hash() -> u32 {
    sim().state_hash()
}
