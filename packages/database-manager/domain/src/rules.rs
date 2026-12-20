//! Domain decisions and row operations extracted to Lean by Aeneas.
//! Keep adapters for storage, codecs and errors in the calling modules.

pub fn decimal_valid(precision: u32, scale: u32) -> bool {
    precision != 0 && precision <= 28 && scale <= precision
}

pub fn decimal_fits(
    precision: u32,
    scale: u32,
    whole: u32,
    fraction: u32,
) -> bool {
    decimal_valid(precision, scale)
        && whole <= precision - scale
        && fraction <= scale
}

/// None signals a malformed definition, including legacy definitions.
pub fn decimal_widens(
    old_precision: u32,
    old_scale: u32,
    new_precision: u32,
    new_scale: u32,
) -> Option<bool> {
    if !decimal_valid(old_precision, old_scale)
        || !decimal_valid(new_precision, new_scale)
    {
        return None;
    }
    Some(
        new_scale >= old_scale
            && new_precision - new_scale >= old_precision - old_scale,
    )
}

/// An ID is compared byte-for-byte. Only an unset cell can project a DataId.
pub enum IdValue<'a> {
    Unset,
    Id(&'a [u8]),
    Other,
}

pub fn auto_id_input_allowed(input: IdValue<'_>) -> bool {
    match input {
        IdValue::Unset => true,
        IdValue::Id(id) => id.is_empty(),
        IdValue::Other => false,
    }
}

pub fn id_update_allowed(
    auto: bool,
    record: &[u8],
    stored: IdValue<'_>,
    input: IdValue<'_>,
) -> bool {
    let IdValue::Id(id) = input else {
        return false;
    };
    // Command normalization turns an empty ID into Clear. Even a stored
    // empty string in a historical envelope must not authorize a deletion.
    if id.is_empty() {
        return false;
    }
    match stored {
        IdValue::Id(value) => *id == *value,
        IdValue::Unset => auto && *id == *record,
        IdValue::Other => false,
    }
}

pub fn next_version(current: u64) -> Option<u64> {
    current.checked_add(1)
}

/// The caller builds the occupancy map from legacy field numbers.
pub fn first_free(occupied: &[bool]) -> Option<usize> {
    let mut i = 0;
    while i < occupied.len() {
        if !occupied[i] {
            return Some(i);
        }
        i += 1;
    }
    None
}

/// Metadata needed before evaluating any formula expressions.
pub struct RemovalOwner {
    pub same_tenant: bool,
    pub same_database: bool,
    pub id_in_batch: bool,
}

pub enum RemovedInputs {
    None,
    Formula { input: bool },
    Rollup { relation: bool, target: bool },
}

/// Read facts from a single, consistent snapshot of the property definitions.
pub trait RemovalQuery<T> {
    type Error;
    fn owner(&self, field: &T) -> RemovalOwner;
    fn inputs(
        &self,
        field: &T,
        local: bool,
    ) -> Result<RemovedInputs, Self::Error>;
}

pub fn blocks_removal<T, Q: RemovalQuery<T>>(
    query: &Q,
    field: &T,
) -> Result<bool, Q::Error> {
    let owner = query.owner(field);
    if !owner.same_tenant || (owner.same_database && owner.id_in_batch) {
        return Ok(false);
    }
    Ok(match query.inputs(field, owner.same_database)? {
        RemovedInputs::None => false,
        RemovedInputs::Formula { input } => owner.same_database && input,
        RemovedInputs::Rollup { relation, target } => {
            (owner.same_database && relation) || target
        }
    })
}

pub fn removal_allowed<T, Q: RemovalQuery<T>>(
    query: &Q,
    dependents: &[T],
) -> Result<bool, Q::Error> {
    let mut i = 0;
    while i < dependents.len() {
        if blocks_removal(query, &dependents[i])? {
            return Ok(false);
        }
        i += 1;
    }
    Ok(true)
}

/// Borrow the original property ID without building a second row of keys.
pub trait RecordField {
    fn key(&self) -> &[u8];
}

pub fn position<T: RecordField>(row: &[T], key: &[u8]) -> Option<usize> {
    let mut i = 0;
    while i < row.len() {
        if row[i].key() == key {
            return Some(i);
        }
        i += 1;
    }
    None
}

/// Keep the order of restored fields. Only missing keys are appended.
pub fn put<T: RecordField>(row: &mut Vec<T>, value: T) {
    if let Some(index) = position(row, value.key()) {
        row[index] = value;
    } else {
        row.push(value);
    }
}

/// Apply validated changes in order. Keep the same changes for persistence.
pub fn apply_patch<T: RecordField, E, F: Fn(&E) -> T>(
    row: &mut Vec<T>,
    edits: &[E],
    materialize: F,
) {
    let mut i = 0;
    while i < edits.len() {
        put(row, materialize(&edits[i]));
        i += 1;
    }
}

/// The domain supplies the value checks and retains its detailed errors.
pub trait Replacement: RecordField {
    type Error;
    fn missing(&self) -> Self::Error;
    fn check_replacement(&self, next: &Self) -> Result<(), Self::Error>;
}

pub fn replacement_position<T: Replacement>(
    row: &[T],
    next: &T,
) -> Result<usize, T::Error> {
    let Some(index) = position(row, next.key()) else {
        return Err(next.missing());
    };
    row[index].check_replacement(next)?;
    Ok(index)
}

/// Resolve and validate against the original row before the first write.
/// Callers reject duplicate keys. Swapping moves each validated value into
/// place without cloning or allocating another copy of the row.
pub fn replace_many<T: Replacement>(
    row: &mut [T],
    mut edits: Vec<T>,
) -> Result<(), T::Error> {
    let mut positions = Vec::with_capacity(edits.len());
    let mut i = 0;
    while i < edits.len() {
        positions.push(replacement_position(row, &edits[i])?);
        i += 1;
    }
    let mut j = 0;
    while j < edits.len() {
        std::mem::swap(&mut row[positions[j]], &mut edits[j]);
        j += 1;
    }
    Ok(())
}
