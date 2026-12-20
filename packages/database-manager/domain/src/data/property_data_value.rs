use super::*;
use crate::{ComputedValue, QuantityValue, TypeDecimal, TypeQuantity};
use std::fmt;
use value_object::Location;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub enum PropertyDataValue {
    String(String),
    Integer(i32),
    Html(String),
    Markdown(String),
    Relation(DatabaseId, Vec<DataId>),
    Id(String),
    Location(Location),
    Select(SelectItemId),
    MultiSelect(Vec<SelectItemId>),
    Date(String), // YYYY-MM-DD or canonical UTC RFC 3339 date-time
    Image(String), // Image URL
    /// A block document, stored as the editor's own JSON.
    RichText(serde_json::Value),
    Boolean(bool),
    Member(value_object::UserId),
    Decimal(String),
    Quantity(QuantityValue),
    Formula(ComputedValue),
    Rollup(ComputedValue),
}

impl PropertyDataValue {
    /// Parse a value received by a Database BC command.
    ///
    /// Relation commands contain only target DataIds. The configured
    /// TypeRelation is authoritative for the target DatabaseId.
    pub fn new(
        value: &str,
        property_type: &PropertyType,
    ) -> errors::Result<Self> {
        Self::parse_command(value, property_type)
    }

    /// Restore a value from the legacy `value0..value50` representation.
    ///
    /// Legacy Relation values contain `database_id,data_id...`. The encoded
    /// DatabaseId is checked against the configured TypeRelation rather than
    /// being trusted as the relation target.
    pub fn from_storage(
        value: &str,
        property_type: &PropertyType,
    ) -> errors::Result<Self> {
        LegacyPropertyTypeReader::decode_value(value, property_type)
    }

    /// Wrap this compatibility value in the versioned kernel envelope.
    pub fn canonical_value(
        &self,
        property_type: &PropertyType,
    ) -> errors::Result<KnownPropertyValue> {
        let config = property_type.canonical_config();
        BUILTIN_PROPERTY_TYPE_REGISTRY.normalize_value(&config, self)
    }

    /// Encode the normalized v1 payload without using the legacy string/CSV
    /// representation.
    pub fn encode_canonical(
        &self,
        property_type: &PropertyType,
    ) -> errors::Result<serde_json::Value> {
        let config = property_type.canonical_config();
        BUILTIN_PROPERTY_TYPE_REGISTRY.encode_value(&config, self)
    }

    pub fn property_type(&self) -> PropertyType {
        match self {
            PropertyDataValue::String(_) => PropertyType::String,
            PropertyDataValue::Integer(_) => PropertyType::Integer,
            PropertyDataValue::Html(_) => PropertyType::Html,
            PropertyDataValue::Markdown(_) => PropertyType::Markdown,
            PropertyDataValue::Relation(id, _) => {
                PropertyType::Relation(TypeRelation::new(id.clone()))
            }
            PropertyDataValue::Id(_) => PropertyType::Id(TypeId::default()),
            PropertyDataValue::Location(_) => {
                PropertyType::Location(TypeLocation::default())
            }
            PropertyDataValue::Select(_) => {
                PropertyType::Select(TypeSelect::default())
            }
            PropertyDataValue::MultiSelect(_) => {
                PropertyType::MultiSelect(TypeMultiSelect::default())
            }
            PropertyDataValue::Date(_) => {
                PropertyType::Date(Default::default())
            }
            PropertyDataValue::Image(_) => PropertyType::Image,
            PropertyDataValue::RichText(_) => PropertyType::RichText,
            PropertyDataValue::Boolean(_) => PropertyType::Boolean,
            PropertyDataValue::Member(_) => PropertyType::Member,
            Self::Decimal(_) => {
                PropertyType::Decimal(TypeDecimal::default())
            }
            Self::Quantity(_) => {
                PropertyType::Quantity(TypeQuantity::default())
            }
            Self::Formula(_) => PropertyType::Formula(crate::TypeFormula {
                expression: crate::FormulaExpr::Literal {
                    value: "0".into(),
                },
                decimal: TypeDecimal::default(),
            }),
            Self::Rollup(_) => PropertyType::Rollup(crate::TypeRollup {
                relation_property_id: "unresolved".into(),
                target_property_id: "unresolved".into(),
                function: crate::RollupFunction::Sum,
                decimal: TypeDecimal::default(),
            }),
        }
    }

    pub fn string_value(&self) -> String {
        match self {
            PropertyDataValue::String(s) => s.clone(),
            PropertyDataValue::Integer(i) => i.to_string(),
            PropertyDataValue::Html(s) => s.clone(),
            PropertyDataValue::Markdown(s) => s.clone(),
            PropertyDataValue::Relation(db_id, data_ids) => format!(
                "{}{}",
                db_id,
                if data_ids.is_empty() {
                    String::new()
                } else {
                    format!(
                        ",{}",
                        data_ids
                            .iter()
                            .map(ToString::to_string)
                            .collect::<Vec<_>>()
                            .join(",")
                    )
                }
            ),
            PropertyDataValue::Id(auto_generate) => {
                auto_generate.to_string()
            }
            PropertyDataValue::Location(location) => location.to_string(),
            PropertyDataValue::Select(option_id) => option_id.to_string(),
            PropertyDataValue::MultiSelect(option_ids) => option_ids
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join(","),
            PropertyDataValue::Date(date) => date.clone(),
            PropertyDataValue::Image(url) => url.clone(),
            // The document's text, not its JSON. This feeds search and
            // index paths, where raw structural keys would be noise.
            //
            // Note this is NOT an emptiness signal for rich text: a
            // document holding only an image has no text but is not empty.
            // PropertyValueCommand::into_value handles that explicitly.
            PropertyDataValue::RichText(document) => {
                crate::rich_text::plain_text(document)
            }
            // Never empty, so a `false` survives the legacy "empty means
            // cleared" normalization instead of erasing itself on write.
            PropertyDataValue::Boolean(flag) => flag.to_string(),
            PropertyDataValue::Member(id) => id.to_string(),
            Self::Decimal(value) => value.clone(),
            Self::Quantity(value) => {
                serde_json::to_string(value).expect("quantity JSON")
            }
            Self::Formula(value) | Self::Rollup(value) => {
                serde_json::to_string(value).expect("computed JSON")
            }
        }
    }

    fn parse_command(
        text: &str,
        property_type: &PropertyType,
    ) -> errors::Result<Self> {
        match property_type {
            PropertyType::String => Self::parse_string(text),
            PropertyType::Integer => Self::parse_integer(text),
            PropertyType::Html => Self::parse_html(text),
            PropertyType::Markdown => Self::parse_markdown(text),
            PropertyType::Relation(relation) => {
                Self::parse_relation_command(text, relation)
            }
            PropertyType::Id(_) => Self::parse_id(text),
            PropertyType::Location(_) => Self::parse_location(text),
            PropertyType::Select(_) => Self::parse_select(text),
            PropertyType::MultiSelect(_) => Self::parse_multi_select(text),
            PropertyType::Date(_) => Self::parse_date(text),
            PropertyType::Image => Self::parse_image(text),
            PropertyType::RichText => Self::parse_rich_text(text),
            PropertyType::Boolean => Self::parse_boolean(text),
            PropertyType::Member => Ok(Self::Member(text.parse()?)),
            PropertyType::Decimal(config) => {
                Ok(Self::Decimal(config.normalize(text)?))
            }
            PropertyType::Quantity(config) => Ok(Self::Quantity(
                config.normalize(
                    &serde_json::from_str(text)
                        .map_err(errors::Error::invalid)?,
                )?,
            )),
            PropertyType::Formula(_) => Ok(Self::Formula(
                serde_json::from_str(text)
                    .map_err(errors::Error::invalid)?,
            )),
            PropertyType::Rollup(_) => Ok(Self::Rollup(
                serde_json::from_str(text)
                    .map_err(errors::Error::invalid)?,
            )),
        }
    }

    /// Parse the canonical `true`/`false` text, plus the encodings a
    /// spreadsheet or a legacy integer column realistically delivers.
    fn parse_boolean(input: &str) -> errors::Result<PropertyDataValue> {
        let flag = match input.trim().to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" | "on" => true,
            "false" | "0" | "no" | "off" => false,
            _ => {
                return Err(errors::Error::business_logic(
                    "Boolean value must be true or false",
                ));
            }
        };
        Ok(PropertyDataValue::Boolean(flag))
    }

    fn parse_string(input: &str) -> errors::Result<PropertyDataValue> {
        Ok(PropertyDataValue::String(input.to_string()))
    }

    fn parse_integer(input: &str) -> errors::Result<PropertyDataValue> {
        if input.is_empty() {
            return Ok(PropertyDataValue::Integer(0));
        }
        Ok(PropertyDataValue::Integer(input.parse()?))
    }

    fn parse_html(input: &str) -> errors::Result<PropertyDataValue> {
        // TODO: add English comment
        if input.len() > 3145728 {
            return Err(errors::Error::business_logic(
                "HTML size is too large. Max size is 3145728 bytes.",
            ));
        }
        // TODO: add English comment
        // let document = scraper::Html::parse_fragment(input);
        // if !document.errors.is_empty() {
        //     let errs = document
        //         .errors
        //         .iter()
        //         .map(|e| e.to_string())
        //         .collect::<Vec<_>>()
        //         .join("\n");
        //     return Err(errors::Error::business_logic(format!(
        //         "Invalid HTML: {}",
        //         errs
        //     )));
        // }
        Ok(PropertyDataValue::Html(input.to_string()))
    }

    fn parse_markdown(input: &str) -> errors::Result<PropertyDataValue> {
        const MAX_MARKDOWN_SIZE_BYTES: usize = 65_535;
        if input.len() > MAX_MARKDOWN_SIZE_BYTES {
            return Err(errors::Error::business_logic(
                "Markdown size is too large. Max size is 65535 bytes.",
            ));
        }
        Ok(PropertyDataValue::Markdown(input.to_string()))
    }

    /// Parse the JSON text a rich text document round-trips as through
    /// the legacy LONGTEXT column.
    ///
    /// Non-JSON input is treated as Markdown and converted. This is the
    /// legacy/compat text boundary, and two callers legitimately deliver
    /// Markdown here: the GitHub import writes a file body into the content
    /// property whatever its type, and a property converted in place from
    /// Markdown still has its old text in the legacy column until the next
    /// write persists JSON. The strict boundary is the API input adapter,
    /// which rejects non-JSON rather than converting.
    fn parse_rich_text(input: &str) -> errors::Result<PropertyDataValue> {
        if let Ok(document) =
            serde_json::from_str::<serde_json::Value>(input)
        {
            // Only a block document counts; a bare JSON scalar such as
            // "42" is somebody's Markdown, not a document.
            if document.is_array() || document.get("blocks").is_some() {
                return Ok(PropertyDataValue::RichText(document));
            }
        }
        Ok(PropertyDataValue::RichText(
            crate::rich_text::from_markdown(input),
        ))
    }

    fn parse_relation_command(
        input: &str,
        relation: &TypeRelation,
    ) -> errors::Result<PropertyDataValue> {
        let ids = Self::parse_relation_data_ids(input)?;
        Ok(PropertyDataValue::Relation(
            relation.database_id.clone(),
            ids,
        ))
    }

    fn parse_relation_data_ids(input: &str) -> errors::Result<Vec<DataId>> {
        if input.is_empty() {
            return Ok(vec![]);
        }

        input.split(',').map(Self::parse_relation_data_id).collect()
    }

    fn parse_relation_data_id(input: &str) -> errors::Result<DataId> {
        if input.is_empty() {
            return Err(Self::invalid_relation_value());
        }

        input
            .parse::<DataId>()
            .map_err(|_| Self::invalid_relation_value())
    }

    fn invalid_relation_value() -> errors::Error {
        errors::Error::invalid("relation value")
    }

    fn parse_id(input: &str) -> errors::Result<PropertyDataValue> {
        Ok(PropertyDataValue::Id(input.to_string()))
    }

    fn parse_location(input: &str) -> errors::Result<PropertyDataValue> {
        let location = input.parse::<Location>()?;
        Ok(PropertyDataValue::Location(location))
    }

    fn parse_select(input: &str) -> errors::Result<PropertyDataValue> {
        if input.is_empty() {
            return Err(errors::Error::business_logic(
                "Select item id is empty",
            ));
        }
        let select_item_id = SelectItemId::from_str(input)?;
        Ok(PropertyDataValue::Select(select_item_id))
    }

    fn parse_multi_select(
        input: &str,
    ) -> errors::Result<PropertyDataValue> {
        if input.is_empty() {
            return Ok(PropertyDataValue::MultiSelect(vec![]));
        }
        let ids = input
            .split(',')
            .map(SelectItemId::from_str)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(PropertyDataValue::MultiSelect(ids))
    }

    fn parse_date(input: &str) -> errors::Result<PropertyDataValue> {
        if input.is_empty() {
            return Err(errors::Error::business_logic(
                "Date value cannot be empty",
            ));
        }
        if input.starts_with("0000-") {
            return Err(errors::Error::business_logic(
                "Date year must be greater than 0000",
            ));
        }
        if chrono::NaiveDate::parse_from_str(input, "%Y-%m-%d").is_ok() {
            return Ok(PropertyDataValue::Date(input.to_string()));
        }
        let datetime = chrono::DateTime::parse_from_rfc3339(input)
            .map_err(|error| {
                errors::Error::business_logic(error.to_string())
            })?;
        Ok(PropertyDataValue::Date(
            datetime
                .with_timezone(&chrono::Utc)
                .to_rfc3339_opts(chrono::SecondsFormat::Nanos, true),
        ))
    }

    fn parse_image(input: &str) -> errors::Result<PropertyDataValue> {
        const MAX_IMAGE_URL_SIZE_BYTES: usize = 2048;
        if input.len() > MAX_IMAGE_URL_SIZE_BYTES {
            return Err(errors::Error::business_logic(
                "Image URL is too long. Max size is 2048 bytes.",
            ));
        }
        Ok(PropertyDataValue::Image(input.to_string()))
    }
}

impl FromStr for PropertyDataValue {
    type Err = anyhow::Error;
    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.parse::<i32>() {
            Ok(parsed_num) => Ok(Self::Integer(parsed_num)),
            Err(_) => Ok(Self::String(s.to_string())),
        }
    }
}

/// TODO: add English documentation
impl fmt::Display for PropertyDataValue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{self:?}")
    }
}

#[cfg(test)]
mod unit {
    use super::*;
    use rstest::*;

    const RELATION_DATABASE: &str = "db_01hmp05xtq6fs5mmk8fg125cy7";
    const OTHER_DATABASE: &str = "db_01hmp05xtq6fs5mmk8fg125cy8";
    const RELATION_DATA_1: &str = "data_01hmp06dkf89pzjp75p1p6gfw7";
    const RELATION_DATA_2: &str = "data_01hmp076wtgn1m5m5ap0zp8y28";

    fn relation_property_type(database_id: &str) -> PropertyType {
        PropertyType::Relation(TypeRelation::new(
            database_id.parse().expect("valid test DatabaseId"),
        ))
    }

    #[test]
    fn legacy_relation_storage_round_trips() {
        let input = format!(
            "{RELATION_DATABASE},{RELATION_DATA_1},{RELATION_DATA_2}"
        );

        let actual = PropertyDataValue::from_storage(
            &input,
            &relation_property_type(RELATION_DATABASE),
        )
        .expect("valid legacy Relation storage");

        assert_eq!(actual.string_value(), input);
    }

    #[test]
    fn legacy_relation_storage_without_targets_round_trips() {
        let actual = PropertyDataValue::from_storage(
            RELATION_DATABASE,
            &relation_property_type(RELATION_DATABASE),
        )
        .expect("an empty Relation target set is valid");

        assert_eq!(actual.string_value(), RELATION_DATABASE);
    }

    #[test]
    fn invalid_relation_data_id_returns_an_error_instead_of_panicking() {
        let input = format!("{RELATION_DATABASE},not-a-data-id");

        let error = PropertyDataValue::from_storage(
            &input,
            &relation_property_type(RELATION_DATABASE),
        )
        .expect_err("an invalid DataId must be rejected");

        assert!(error.is_bad_request());
    }

    #[test]
    fn trailing_relation_separator_is_rejected() {
        let input = format!("{RELATION_DATABASE},{RELATION_DATA_1},");

        let error = PropertyDataValue::from_storage(
            &input,
            &relation_property_type(RELATION_DATABASE),
        )
        .expect_err("a trailing separator creates an invalid empty DataId");

        assert!(error.is_bad_request());
    }

    #[test]
    fn legacy_relation_storage_requires_a_database_id() {
        let input = format!(",{RELATION_DATA_1}");
        let error = PropertyDataValue::from_storage(
            &input,
            &relation_property_type(RELATION_DATABASE),
        )
        .expect_err("legacy storage must start with a DatabaseId");

        assert!(error.is_bad_request());
    }

    #[test]
    fn legacy_relation_database_must_match_the_configured_relation() {
        let input = format!("{OTHER_DATABASE},{RELATION_DATA_1}");

        let error = PropertyDataValue::from_storage(
            &input,
            &relation_property_type(RELATION_DATABASE),
        )
        .expect_err("stored DatabaseId cannot override TypeRelation");

        assert!(error.is_bad_request());
    }

    #[test]
    fn relation_command_derives_database_from_the_configured_relation() {
        let input = format!("{RELATION_DATA_1},{RELATION_DATA_2}");
        let expected_database: DatabaseId =
            RELATION_DATABASE.parse().expect("valid test DatabaseId");
        let expected_ids = vec![
            RELATION_DATA_1.parse().expect("valid test DataId"),
            RELATION_DATA_2.parse().expect("valid test DataId"),
        ];

        let actual = PropertyDataValue::new(
            &input,
            &relation_property_type(RELATION_DATABASE),
        )
        .expect("command Relation input contains only DataIds");

        assert_eq!(
            actual,
            PropertyDataValue::Relation(expected_database, expected_ids)
        );
        assert_eq!(
            actual.string_value(),
            format!(
                "{RELATION_DATABASE},{RELATION_DATA_1},{RELATION_DATA_2}"
            )
        );
    }

    #[test]
    fn relation_command_rejects_an_invalid_data_id_without_panicking() {
        let error = PropertyDataValue::new(
            "not-a-data-id",
            &relation_property_type(RELATION_DATABASE),
        )
        .expect_err("an invalid command DataId must be rejected");

        assert!(error.is_bad_request());
    }

    #[test]
    fn relation_command_rejects_the_legacy_storage_shape() {
        let input = format!("{RELATION_DATABASE},{RELATION_DATA_1}");

        let error = PropertyDataValue::new(
            &input,
            &relation_property_type(RELATION_DATABASE),
        )
        .expect_err("command input must not contain a legacy DatabaseId");

        assert!(error.is_bad_request());
    }

    #[test]
    fn empty_relation_command_uses_the_configured_database() {
        let actual = PropertyDataValue::new(
            "",
            &relation_property_type(RELATION_DATABASE),
        )
        .expect("an empty Relation target set is valid command input");

        assert_eq!(actual.string_value(), RELATION_DATABASE);
    }

    // TODO: add English comment
    #[rstest]
    #[case("aaa")]
    #[case("<!DOCTYPE html>")]
    #[case("<p>a</p>")]
    #[case(
        r#"
    <!DOCTYPE html>
    <meta charset="utf-8">
    <title>Hello, world!</title>
    <h1 class="foo">Hello, <i>world!</i></h1>
"#
    )]
    fn test_parse_html(#[case] html: &str) {
        assert!(PropertyDataValue::parse_html(html).is_ok());
    }

    #[rstest]
    #[case("")]
    #[case("# Heading")]
    #[case("- list item\n- another item")]
    fn test_parse_markdown(#[case] markdown: &str) {
        assert!(PropertyDataValue::parse_markdown(markdown).is_ok());
    }

    #[rstest]
    #[should_panic]
    #[case(&"a".repeat(65_536))]
    fn test_parse_markdown_over_limit(#[case] markdown: &str) {
        PropertyDataValue::parse_markdown(markdown).unwrap();
    }

    // TODO: add English comment
    #[rstest]
    #[case("35.6812362,139.7649361")] // TODO: add English comment
    #[case("0,0")] // TODO: add English comment
    #[case("-33.8688197,151.2092955")] // TODO: add English comment
    #[case("90,180")] // TODO: add English comment
    #[case("-90,-180")] // TODO: add English comment
    fn test_parse_location_valid(#[case] input: &str) {
        let result = PropertyDataValue::new(
            input,
            &PropertyType::Location(TypeLocation::default()),
        );
        assert!(result.is_ok());
        assert_eq!(input, result.unwrap().string_value());
    }

    #[rstest]
    #[should_panic]
    #[case("invalid,139.7649361")] // TODO: add English comment
    #[should_panic]
    #[case("35.6812362,invalid")] // TODO: add English comment
    #[should_panic]
    #[case("35.6812362")] // TODO: add English comment
    #[should_panic]
    #[case("91,180")] // TODO: add English comment
    #[should_panic]
    #[case("90,181")] // TODO: add English comment
    fn test_parse_location_invalid(#[case] input: &str) {
        let _ = PropertyDataValue::new(
            input,
            &PropertyType::Location(TypeLocation::default()),
        )
        .unwrap();
    }

    // TODO: add English comment
    #[rstest]
    #[case("String", PropertyType::String, PropertyDataValue::String("String".to_string()))]
    #[case("", PropertyType::String, PropertyDataValue::String("".to_string()))]
    #[case("0", PropertyType::Integer, PropertyDataValue::Integer(0))]
    #[should_panic]
    #[case(
        "21474836480",
        PropertyType::Integer,
        PropertyDataValue::Integer(0)
    )]
    #[should_panic]
    #[case("0.1", PropertyType::Integer, PropertyDataValue::Integer(0))]
    #[case("", PropertyType::Integer, PropertyDataValue::Integer(0))]
    #[case("aaa", PropertyType::Html, PropertyDataValue::Html("aaa".to_string()))]
    #[case("<!DOCTYPE html>", PropertyType::Html, PropertyDataValue::Html("<!DOCTYPE html>".to_string()))]
    #[case("<p>a</p>", PropertyType::Html, PropertyDataValue::Html("<p>a</p>".to_string()))]
    #[case("# heading", PropertyType::Markdown, PropertyDataValue::Markdown("# heading".to_string()))]
    #[case("", PropertyType::Markdown, PropertyDataValue::Markdown("".to_string()))]
    #[case(r#"
        <!DOCTYPE html>
        <meta charset="utf-8">
        <title>Hello, world!</title>
        <h1 class="foo">Hello, <i>world!</i></h1>
    "#,
    PropertyType::Html, PropertyDataValue::Html(r#"
        <!DOCTYPE html>
        <meta charset="utf-8">
        <title>Hello, world!</title>
        <h1 class="foo">Hello, <i>world!</i></h1>
    "#.to_string()))]
    #[case("35.6812362,139.7649361", PropertyType::Location(TypeLocation::default()), {
        let location = "35.6812362,139.7649361".parse::<Location>().unwrap();
        PropertyDataValue::Location(location)
    })]
    #[case("https://example.com/image.png", PropertyType::Image, PropertyDataValue::Image("https://example.com/image.png".to_string()))]
    #[case("", PropertyType::Image, PropertyDataValue::Image("".to_string()))]
    fn test_parse_from_string(
        #[case] input_value: &str,
        #[case] input_property_type: PropertyType,
        #[case] expected: PropertyDataValue,
    ) {
        let actual =
            PropertyDataValue::new(input_value, &input_property_type)
                .unwrap();
        assert_eq!(actual, expected);
    }

    #[test]
    fn test_location_distance_calculation() {
        // TODO: add English comment
        let tokyo_str = "35.6812362,139.7649361";
        let shinjuku_str = "35.6896067,139.7005713";

        // TODO: add English comment
        let tokyo_loc = PropertyDataValue::new(
            tokyo_str,
            &PropertyType::Location(TypeLocation::default()),
        )
        .unwrap();

        let shinjuku_loc = PropertyDataValue::new(
            shinjuku_str,
            &PropertyType::Location(TypeLocation::default()),
        )
        .unwrap();

        // TODO: add English comment
        if let PropertyDataValue::Location(tokyo) = tokyo_loc {
            if let PropertyDataValue::Location(shinjuku) = shinjuku_loc {
                // TODO: add English comment
                let distance = tokyo.distance_to(&shinjuku);

                // TODO: add English comment
                println!("計算された距離: {distance}km");
                assert!((distance - 5.9).abs() < 1.0);
            } else {
                panic!("新宿駅の位置情報が取得できませんでした");
            }
        } else {
            panic!("東京駅の位置情報が取得できませんでした");
        }
    }

    // Test parse_date with various date formats and edge cases
    #[rstest]
    // Valid dates
    #[case("2024-01-01", true)] // New Year's Day
    #[case("2024-12-31", true)] // Last day of year
    #[case("2024-02-29", true)] // Leap year February 29
    #[case("2023-02-28", true)] // Non-leap year February 28
    #[case("2024-01-31", true)] // January 31
    #[case("2024-04-30", true)] // April 30
    #[case("2024-06-30", true)] // June 30
    #[case("2024-09-30", true)] // September 30
    #[case("2024-11-30", true)] // November 30
    #[case("0001-01-01", true)] // Minimum year
    #[case("9999-12-31", true)] // Maximum year
    // Invalid dates
    #[case("", false)] // Empty string
    #[case("2024-01", false)] // Missing day
    #[case("2024-01-01-01", false)] // Too many parts
    #[case("2024/01/01", false)] // Wrong separator
    #[case("2024-13-01", false)] // Invalid month (13)
    #[case("2024-00-01", false)] // Invalid month (0)
    #[case("2024-01-00", false)] // Invalid day (0)
    #[case("2024-01-32", false)] // Invalid day (32)
    #[case("2024-02-30", false)] // February 30 (invalid)
    #[case("2024-04-31", false)] // April 31 (invalid)
    #[case("2023-02-29", false)] // Non-leap year February 29 (invalid)
    #[case("2024-06-31", false)] // June 31 (invalid)
    #[case("2024-09-31", false)] // September 31 (invalid)
    #[case("2024-11-31", false)] // November 31 (invalid)
    #[case("0000-01-01", false)] // Year too small (0)
    #[case("10000-01-01", false)] // Year too large (10000)
    #[case("abc-01-01", false)] // Invalid year format
    #[case("2024-abc-01", false)] // Invalid month format
    #[case("2024-01-abc", false)]
    // Invalid day format
    // Note: "2024-1-1" is actually accepted by the current implementation
    // as it parses successfully (year=2024, month=1, day=1)
    #[case("2024-1-1", true)] // Missing zero padding (accepted by current implementation)
    fn test_parse_date(#[case] input: &str, #[case] should_succeed: bool) {
        let result = PropertyDataValue::new(
            input,
            &PropertyType::Date(Default::default()),
        );
        if should_succeed {
            assert!(
                result.is_ok(),
                "Expected parse_date to succeed for '{}', but got error: {:?}",
                input,
                result.err()
            );
            if let Ok(PropertyDataValue::Date(date_str)) = result {
                assert_eq!(
                    date_str, input,
                    "Date string should match input"
                );
            } else {
                panic!("Expected Date variant, got {:?}", result);
            }
        } else {
            assert!(
                result.is_err(),
                "Expected parse_date to fail for '{}', but got success: {:?}",
                input,
                result.ok()
            );
        }
    }

    #[test]
    fn test_parse_date_leap_years() {
        // Test various leap year scenarios
        let leap_years = vec![
            "2000-02-29",
            "2004-02-29",
            "2008-02-29",
            "2012-02-29",
            "2016-02-29",
            "2020-02-29",
            "2024-02-29",
        ];
        for date_str in leap_years {
            let result = PropertyDataValue::new(
                date_str,
                &PropertyType::Date(Default::default()),
            );
            assert!(
                result.is_ok(),
                "Leap year date '{}' should be valid, but got error: {:?}",
                date_str,
                result.err()
            );
        }

        // Test non-leap years (should reject February 29)
        let non_leap_years = vec![
            "2001-02-29",
            "2002-02-29",
            "2003-02-29",
            "1900-02-29",
            "2100-02-29",
        ];
        for date_str in non_leap_years {
            let result = PropertyDataValue::new(
                date_str,
                &PropertyType::Date(Default::default()),
            );
            assert!(
                result.is_err(),
                "Non-leap year date '{}' should be invalid, but got success: {:?}",
                date_str,
                result.ok()
            );
        }
    }

    #[test]
    fn test_parse_date_month_end_boundaries() {
        // Test last day of each month in a non-leap year
        let valid_month_ends = vec![
            "2023-01-31",
            "2023-02-28",
            "2023-03-31",
            "2023-04-30",
            "2023-05-31",
            "2023-06-30",
            "2023-07-31",
            "2023-08-31",
            "2023-09-30",
            "2023-10-31",
            "2023-11-30",
            "2023-12-31",
        ];
        for date_str in valid_month_ends {
            let result = PropertyDataValue::new(
                date_str,
                &PropertyType::Date(Default::default()),
            );
            assert!(
                result.is_ok(),
                "Month end date '{}' should be valid, but got error: {:?}",
                date_str,
                result.err()
            );
        }

        // Test invalid dates (day after month end)
        let invalid_dates = vec![
            "2023-01-32",
            "2023-02-29",
            "2023-03-32",
            "2023-04-31",
            "2023-05-32",
            "2023-06-31",
            "2023-07-32",
            "2023-08-32",
            "2023-09-31",
            "2023-10-32",
            "2023-11-31",
            "2023-12-32",
        ];
        for date_str in invalid_dates {
            let result = PropertyDataValue::new(
                date_str,
                &PropertyType::Date(Default::default()),
            );
            assert!(
                result.is_err(),
                "Invalid date '{}' should be rejected, but got success: {:?}",
                date_str,
                result.ok()
            );
        }
    }
}
