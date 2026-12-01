//! JSON Schema 2020-12 validation for a plugin's payload and decision.
//!
//! A plugin's schemas are built with `$id` set to
//! `pinrail-plugin://<name>/<version>/<key>`, so a relative `$ref` such as
//! `payload.schema.json` resolves to a URI under that prefix, and the
//! retriever maps such URIs back to files in the plugin directory and nowhere
//! else. Violations keep a fixed wording and order, recorded in the API tests'
//! fixtures, because plugins render them.

use std::path::{Component, Path, PathBuf};

use jsonschema::error::{TypeKind, ValidationErrorKind};
use jsonschema::{Draft, Retrieve, Uri, Validator};
use serde_json::Value;

use crate::Violation;

const SCHEME: &str = "pinrail-plugin://";

pub struct Schema {
    validator: Validator,
    /// The compiled schema, and where its `$ref`s are read from, to name
    /// the properties an object takes when it has one too many
    root: Value,
    sources: Option<Retriever>,
}

impl std::fmt::Debug for Schema {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Schema")
    }
}

/// The `$id` prefix for a plugin, ending in a slash.
pub fn prefix(name: &str, version: &str) -> String {
    format!("{SCHEME}{name}/{version}/")
}

impl Schema {
    /// Compiles `schema` for the plugin at `dir`. `key` names the manifest
    /// field, e.g. `payload_schema`, and becomes the schema's `$id` suffix.
    pub fn compile(
        dir: &Path,
        name: &str,
        version: &str,
        key: &str,
        schema: &Value,
    ) -> Result<Self, String> {
        let Value::Object(map) = schema else {
            return Err(format!("{key} must be a JSON Schema object"));
        };
        let prefix = prefix(name, version);
        let mut root = map.clone();
        root.entry("$schema").or_insert_with(|| {
            Value::String("https://json-schema.org/draft/2020-12/schema".into())
        });
        root.insert("$id".into(), Value::String(format!("{prefix}{key}")));

        let retriever = Retriever {
            prefix,
            dir: dir.to_path_buf(),
        };
        let root = Value::Object(root);
        jsonschema::options()
            .with_draft(Draft::Draft202012)
            .with_retriever(retriever.clone())
            .build(&root)
            .map(|validator| Schema {
                validator,
                root,
                sources: Some(retriever),
            })
            .map_err(|error| format!("{key}: {error}"))
    }

    /// Compiles a schema that stands alone: no `$ref` to anything outside
    /// it, such as the manifest schema the core carries.
    pub fn standalone(schema: &Value) -> Result<Self, String> {
        jsonschema::options()
            .with_draft(Draft::Draft202012)
            .build(schema)
            .map(|validator| Schema {
                validator,
                root: schema.clone(),
                sources: None,
            })
            .map_err(|error| error.to_string())
    }

    /// Every violation, sorted by path, with leaf messages only.
    pub fn validate(&self, instance: &Value) -> Vec<Violation> {
        let mut violations: Vec<Violation> = Vec::new();
        for error in self.validator.iter_errors(instance) {
            let path = error.instance_path().to_string();
            match error.kind() {
                ValidationErrorKind::AdditionalProperties { unexpected } => {
                    let allowed = self.allowed_properties(&error).unwrap_or_default();
                    for property in unexpected {
                        let mut message = format!(
                            "additional properties are not allowed but found property '{property}'"
                        );
                        if let Some(near) = closest(property, &allowed) {
                            message.push_str(&format!(". Did you mean '{near}'? It"));
                        } else if !allowed.is_empty() {
                            message.push_str(". It");
                        }
                        if !allowed.is_empty() {
                            message
                                .push_str(&format!(" takes {}", join_or(allowed.iter().cloned())));
                        }
                        violations.push(Violation::new(path.clone(), message));
                        violations.push(Violation::new(
                            format!("{path}/{property}"),
                            "unexpected property",
                        ));
                    }
                }
                ValidationErrorKind::Required { property } => {
                    let name = property
                        .as_str()
                        .map(str::to_string)
                        .unwrap_or_else(|| property.to_string());
                    violations.push(Violation::new(
                        path,
                        format!("property '{name}' is required"),
                    ));
                }
                ValidationErrorKind::Type { kind } => {
                    let expected = match kind {
                        TypeKind::Single(t) => t.to_string(),
                        TypeKind::Multiple(types) => types
                            .iter()
                            .map(|t| t.to_string())
                            .collect::<Vec<_>>()
                            .join(" or "),
                    };
                    violations.push(Violation::new(
                        path,
                        format!("value is not of type {expected}"),
                    ));
                }
                ValidationErrorKind::Enum { options } => {
                    let listed = match options {
                        Value::Array(items) => join_or(items.iter().map(|v| v.to_string())),
                        other => other.to_string(),
                    };
                    violations.push(Violation::new(
                        path,
                        format!("value must be one of the enum values: {listed}"),
                    ));
                }
                ValidationErrorKind::MaxLength { limit } => violations.push(Violation::new(
                    path,
                    format!(
                        "the text has {}, and the most it takes is {limit}",
                        characters(error.instance())
                    ),
                )),
                ValidationErrorKind::MinLength { limit } => violations.push(Violation::new(
                    path,
                    format!(
                        "the text has {}, and the least it takes is {limit}",
                        characters(error.instance())
                    ),
                )),
                _ => violations.push(Violation::new(path, error.to_string())),
            }
        }
        violations.sort();
        violations.dedup();
        violations
    }
}

/// How long a text is, as the schema counts it, without the text itself,
/// which can be thousands of characters long.
fn characters(text: &Value) -> String {
    match text.as_str().map(|t| t.chars().count()) {
        Some(1) => "1 character".to_string(),
        Some(n) => format!("{n} characters"),
        None => "a value that is not text".to_string(),
    }
}

impl Schema {
    /// The properties of the object schema whose `additionalProperties`
    /// refused `error`, in the order the schema lists them.
    fn allowed_properties(&self, error: &jsonschema::ValidationError) -> Option<Vec<String>> {
        let location = error.absolute_keyword_location()?.as_str();
        let (base, fragment) = location.split_once('#')?;
        let read;
        let document = if self.root["$id"].as_str().is_none_or(|id| id == base) {
            &self.root
        } else {
            let sources = self.sources.as_ref()?;
            read = sources.read(base).ok()?;
            &read
        };
        let pointer = percent_decode(fragment);
        let object = pointer.strip_suffix("/additionalProperties")?;
        let properties = document.pointer(object)?["properties"].as_object()?;
        Some(properties.keys().cloned().collect())
    }
}

/// An allowed name one or two edits from `name`, such as `title` for
/// `titel`, when there is one.
fn closest<'a>(name: &str, allowed: &'a [String]) -> Option<&'a str> {
    allowed
        .iter()
        .map(|a| (edits(&name.to_lowercase(), &a.to_lowercase()), a))
        .filter(|(n, a)| *n <= 2 && *n < a.chars().count())
        .min_by_key(|(n, _)| *n)
        .map(|(_, a)| a.as_str())
}

/// The Levenshtein distance between two names.
fn edits(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut previous = row[0];
        row[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let current = row[j + 1];
            row[j + 1] = if ca == *cb {
                previous
            } else {
                1 + previous.min(row[j]).min(current)
            };
            previous = current;
        }
    }
    row[b.len()]
}

/// A URI fragment with its `%XX` escapes decoded, such as `%24defs`.
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && let Some(byte) = text
                .get(i + 1..i + 3)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(byte);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn join_or(items: impl Iterator<Item = String>) -> String {
    let items: Vec<String> = items.collect();
    match items.len() {
        0 => String::new(),
        1 => items[0].clone(),
        n => format!("{} or {}", items[..n - 1].join(", "), items[n - 1]),
    }
}

#[derive(Clone)]
struct Retriever {
    prefix: String,
    dir: PathBuf,
}

impl Retrieve for Retriever {
    fn retrieve(
        &self,
        uri: &Uri<String>,
    ) -> Result<Value, Box<dyn std::error::Error + Send + Sync>> {
        self.read(uri.as_str())
    }
}

impl Retriever {
    /// The schema file a URI under the plugin's prefix names.
    fn read(&self, text: &str) -> Result<Value, Box<dyn std::error::Error + Send + Sync>> {
        let Some(relative) = text.strip_prefix(&self.prefix) else {
            return Err(format!(
                "cannot resolve {text}: only files in the plugin directory can be referenced"
            )
            .into());
        };
        let relative = relative.split('#').next().unwrap_or("");
        let path = safe_join(&self.dir, relative).ok_or_else(|| {
            format!("cannot resolve {text}: the path leaves the plugin directory")
        })?;
        let body = std::fs::read_to_string(&path)
            .map_err(|e| format!("cannot load {}: {e}", path.display()))?;
        serde_json::from_str(&body)
            .map_err(|e| format!("{} is not valid JSON: {e}", path.display()).into())
    }
}

/// `dir/relative` when `relative` stays inside `dir`: by its name, and,
/// when it exists, once symbolic links are followed, so a link in a plugin
/// folder cannot reach a file elsewhere on the machine.
pub fn safe_join(dir: &Path, relative: &str) -> Option<PathBuf> {
    let mut out = dir.to_path_buf();
    for component in Path::new(relative).components() {
        match component {
            Component::Normal(part) => out.push(part),
            Component::CurDir => {}
            _ => return None,
        }
    }
    if std::fs::symlink_metadata(&out).is_ok() {
        let real = std::fs::canonicalize(&out).ok()?;
        let base = std::fs::canonicalize(dir).ok()?;
        if !real.starts_with(&base) {
            return None;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn list_dir() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugins/list")
    }

    fn payload_schema() -> Schema {
        let schema = json!({ "$ref": "schemas/payload.schema.json" });
        Schema::compile(&list_dir(), "list", "1", "payload_schema", &schema).unwrap()
    }

    #[test]
    fn valid_payload_has_no_violations() {
        let s = payload_schema();
        assert!(s.validate(&json!({ "groups": [] })).is_empty());
    }

    #[test]
    fn violations_keep_their_wording_and_order() {
        let s = payload_schema();
        assert_eq!(
            s.validate(&json!({ "summary": 1 })),
            vec![
                Violation::new("", "property 'groups' is required"),
                Violation::new("/summary", "value is not of type string"),
            ]
        );
        assert_eq!(
            s.validate(&json!({ "groups": [], "extra": 1, "summary": "x" })),
            vec![
                Violation::new(
                    "",
                    "additional properties are not allowed but found property 'extra'. \
                     It takes summary, severities or groups"
                ),
                Violation::new("/extra", "unexpected property"),
            ]
        );
        assert_eq!(
            s.validate(&json!({ "groups": [{ "title": "g", "items": [{ "id": "x", "title": "t", "bogus": true }] }] })),
            vec![
                Violation::new("/groups/0/items/0", "additional properties are not allowed but found property 'bogus'. It takes id, severity, title, body or meta"),
                Violation::new("/groups/0/items/0/bogus", "unexpected property"),
                Violation::new("/groups/0/items/0/id", "value is not of type integer"),
            ]
        );
    }

    #[test]
    fn an_unknown_property_close_to_an_allowed_one_names_it() {
        let s = payload_schema();
        assert_eq!(
            s.validate(
                &json!({ "groups": [{ "title": "g", "items": [{ "id": 1, "titel": "t" }] }] })
            ),
            vec![
                Violation::new(
                    "/groups/0/items/0",
                    "additional properties are not allowed but found property 'titel'. \
                     Did you mean 'title'? It takes id, severity, title, body or meta"
                ),
                Violation::new("/groups/0/items/0", "property 'title' is required"),
                Violation::new("/groups/0/items/0/titel", "unexpected property"),
            ]
        );
    }

    #[test]
    fn enum_violations_list_the_options() {
        let schema = json!({ "$ref": "schemas/decision.schema.json" });
        let s = Schema::compile(&list_dir(), "list", "1", "decision_schema", &schema).unwrap();
        assert_eq!(
            s.validate(&json!({ "decisions": [{ "id": 1, "action": "maybe" }] })),
            vec![
                Violation::new("", "property 'undecided' is required"),
                Violation::new(
                    "/decisions/0/action",
                    "value must be one of the enum values: \"accept\" or \"reject\""
                ),
            ]
        );
    }

    #[test]
    fn length_violations_give_the_length_and_the_limit_without_the_text() {
        let schema = json!({
            "type": "object",
            "properties": {
                "context": { "type": "string", "maxLength": 10 },
                "id": { "type": "string", "minLength": 2 }
            }
        });
        let s = Schema::standalone(&schema).unwrap();
        assert_eq!(
            s.validate(&json!({ "context": "ééééé ééééé ééééé", "id": "x" })),
            vec![
                Violation::new(
                    "/context",
                    "the text has 17 characters, and the most it takes is 10"
                ),
                Violation::new(
                    "/id",
                    "the text has 1 character, and the least it takes is 2"
                ),
            ]
        );
    }

    #[test]
    fn refs_cannot_leave_the_plugin_directory() {
        let schema = json!({ "$ref": "../../../Cargo.toml" });
        let error =
            Schema::compile(&list_dir(), "list", "1", "payload_schema", &schema).unwrap_err();
        assert!(error.starts_with("payload_schema:"), "{error}");
        assert!(safe_join(Path::new("/p"), "../x").is_none());
        assert_eq!(
            safe_join(Path::new("/p"), "./a/b.json"),
            Some(PathBuf::from("/p/a/b.json"))
        );
    }
}
