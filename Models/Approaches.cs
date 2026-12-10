// ---------------------------------------------------------------------------
// Approaches.cs — the three valuation approaches + reconciliation.
// Mirrors the JS data model (wwwroot/js/core.js createEmptyParcel) 1:1.
// ---------------------------------------------------------------------------
using System.Text.Json.Serialization;

namespace RivCo.Models;

/// <summary>Cost approach inputs (depreciation schedule).</summary>
public class CostApproach
{
    [JsonPropertyName("physicalDepreciationPct")]
    public double PhysicalDepreciationPct { get; set; }

    [JsonPropertyName("functionalDepreciation")]
    public double FunctionalDepreciation { get; set; }

    [JsonPropertyName("economicDepreciation")]
    public double EconomicDepreciation { get; set; }

    [JsonPropertyName("costNotes")]
    public string CostNotes { get; set; } = "";

    [JsonPropertyName("includeInReport")]
    public bool IncludeInReport { get; set; }
}

/// <summary>Income approach inputs (rent, losses, cap rate).</summary>
public class IncomeApproach
{
    /// <summary>"NNN" | "gross" | "modified".</summary>
    [JsonPropertyName("rentType")]
    public string RentType { get; set; } = "NNN";

    [JsonPropertyName("pgiPerSf")]
    public double PgiPerSf { get; set; }

    /// <summary>
    /// Combined vacancy &amp; collection loss rate (% of PGI). Nullable with no
    /// initializer so documents saved before this field existed deserialize to
    /// null and the client's normalizeParcel migration (legacy vacancyPct +
    /// collectionLossPct) fills it in.
    /// </summary>
    [JsonPropertyName("vcPct")]
    public double? VcPct { get; set; }

    /// <summary>Landlord-paid property tax rate (% of EGI); applied for MG / FSG rent types only.</summary>
    [JsonPropertyName("taxRate")]
    public double? TaxRate { get; set; }

    // Legacy split fields — kept so pre-migration documents still round-trip.
    [JsonPropertyName("vacancyPct")]
    public double VacancyPct { get; set; } = 5;

    [JsonPropertyName("collectionLossPct")]
    public double CollectionLossPct { get; set; } = 5;

    [JsonPropertyName("operatingExpensePct")]
    public double OperatingExpensePct { get; set; } = 5;

    [JsonPropertyName("capRate")]
    public double CapRate { get; set; } = 6;

    [JsonPropertyName("incomeNotes")]
    public string IncomeNotes { get; set; } = "";
}

/// <summary>Sales comparison approach: method, remarks, and the comp set.</summary>
public class SalesApproach
{
    /// <summary>"average" | "weighted" | "range".</summary>
    [JsonPropertyName("method")]
    public string Method { get; set; } = "average";

    [JsonPropertyName("remarks")]
    public string Remarks { get; set; } = "";

    /// <summary>
    /// Appraiser-entered final value indicator for the subject in the sales
    /// grid's FINAL row ($/SF for improved property, $/Land SF for vacant
    /// land). 0 = not set (the computed correlated $/SF is used); when &gt; 0
    /// it overrides the computed correlated $/SF. Mirrors JS
    /// createEmptyParcel().sales.subjectFinalValue.
    /// </summary>
    [JsonPropertyName("subjectFinalValue")]
    public double SubjectFinalValue { get; set; } = 0;

    /// <summary>
    /// Appraiser-entered TOTAL $ value (left-pane Sales tab field) used directly
    /// as the sales-comparison value. 0 = not set; when &gt; 0 it takes
    /// precedence over SubjectFinalValue and the computed correlated $/SF.
    /// Mirrors JS createEmptyParcel().sales.finalValue.
    /// </summary>
    [JsonPropertyName("finalValue")]
    public double FinalValue { get; set; } = 0;

    [JsonPropertyName("comparables")]
    public List<ComparableSale> Comparables { get; set; } = new();
}

/// <summary>Reconciliation of the three approaches into the final value.</summary>
public class Reconciliation
{
    [JsonPropertyName("costWeight")]
    public int CostWeight { get; set; }

    [JsonPropertyName("incomeWeight")]
    public int IncomeWeight { get; set; } = 25;

    [JsonPropertyName("salesWeight")]
    public int SalesWeight { get; set; } = 75;

    [JsonPropertyName("finalValue")]
    public double FinalValue { get; set; }

    [JsonPropertyName("rationale")]
    public string Rationale { get; set; } = "";
}
