# Call, extension and runtime declaration navigation

The public protocol exposed differences in named argument navigation, base constructor targets, extension provenance, and runtime declaration locations. Go now follows named arguments to the original parameter declaration and retains the declaring file for extension operators and properties. A getter's inferred return type supplies its field label and the receiver type for subsequent member requests.

Native runtime member and constructor locations come from the same standard declaration text used for analysis. The editor uses the matching declaration file beside the distribution or in the source checkout. A standalone binary can expose its embedded copy when those files are absent.

The DOM declaration parser replaced backtick contents inside comments while normalizing template literal types. Restricting that normalization to code preserves the original member names in hover documentation. Shared requests verify the definition ranges and Markdown against both language servers.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
