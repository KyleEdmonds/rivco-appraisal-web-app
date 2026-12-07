// ---------------------------------------------------------------------------
// AppraisalJson.cs — canonical JSON options for the appraisal model.
//
// The SQLite `data` column and the API both speak camelCase JSON (matching
// the JS data model). Use these options for every (de)serialization of the
// typed models so both sides round-trip losslessly.
// ---------------------------------------------------------------------------
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace RivCo.Models;

/// <summary>Shared <see cref="JsonSerializerOptions"/> for the appraisal model.</summary>
public static class AppraisalJson
{
    /// <summary>
    /// camelCase property naming (matches the JS model and the persisted
    /// JSON blobs), no indentation. NOTE: System.Text.Json drops members
    /// that have no matching property on typed deserialization — the C#
    /// models must mirror the JS data model (core.js createEmptyParcel)
    /// 1:1 or fields are silently lost on every server save.
    /// </summary>
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        WriteIndented = false,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    /// <summary>Serializes an appraisal document to the JSON blob format.</summary>
    public static string Serialize(AppraisalData data) =>
        JsonSerializer.Serialize(data, Options);

    /// <summary>Deserializes a JSON blob into an appraisal document (null-safe).</summary>
    public static AppraisalData? Deserialize(string? json) =>
        string.IsNullOrWhiteSpace(json) ? null : JsonSerializer.Deserialize<AppraisalData>(json, Options);

    /// <summary>Deserializes a JSON node into an appraisal document (null-safe).</summary>
    public static AppraisalData? DeserializeNode(JsonNode? node) =>
        node is null ? null : JsonSerializer.Deserialize<AppraisalData>(node, Options);

    /// <summary>Deserializes and normalizes a JSON blob (fills missing sections with defaults).</summary>
    public static AppraisalData DeserializeNormalized(string? json) =>
        AppraisalData.Normalize(Deserialize(json));

    /// <summary>Serializes a multi-parcel portfolio to the JSON blob format.</summary>
    public static string SerializePortfolio(Portfolio portfolio) =>
        JsonSerializer.Serialize(portfolio, Options);

    /// <summary>
    /// Parses a JSON node into a normalized Portfolio (accepts a portfolio
    /// { parcels } or a legacy single-parcel { property }).
    /// </summary>
    public static Portfolio ParsePortfolio(JsonNode? node) => Portfolio.Parse(node);

    /// <summary>Serializes a comp repository record.</summary>
    public static string SerializeComp(CompRecord comp) =>
        JsonSerializer.Serialize(comp, Options);

    /// <summary>Deserializes a comp repository record (null-safe).</summary>
    public static CompRecord? DeserializeComp(string? json) =>
        string.IsNullOrWhiteSpace(json) ? null : JsonSerializer.Deserialize<CompRecord>(json, Options);

    /// <summary>Serializes tenant (county branding) config.</summary>
    public static string SerializeTenant(TenantConfig tenant) =>
        JsonSerializer.Serialize(tenant, Options);

    /// <summary>Deserializes tenant config (null-safe).</summary>
    public static TenantConfig? DeserializeTenant(string? json) =>
        string.IsNullOrWhiteSpace(json) ? null : JsonSerializer.Deserialize<TenantConfig>(json, Options);
}
