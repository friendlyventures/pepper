function Assert-PepperPublisherOrganization {
  param(
    [Parameter(Mandatory = $true)]
    [byte[]] $SubjectNameDer
  )

  # X.500 display strings escape and quote commas differently. Read the actual
  # organization attribute (OID 2.5.4.10) from the certificate's encoded name.
  $bytes = [System.ReadOnlyMemory[byte]]::new($SubjectNameDer)
  $reader = [System.Formats.Asn1.AsnReader]::new($bytes, [System.Formats.Asn1.AsnEncodingRules]::DER)
  $name = $reader.ReadSequence()
  $organizations = [System.Collections.Generic.List[string]]::new()
  while ($name.HasData) {
    $rdn = $name.ReadSetOf()
    if (-not $rdn.HasData) { throw 'Invalid empty publisher RDN' }
    while ($rdn.HasData) {
      $attribute = $rdn.ReadSequence()
      $oid = $attribute.ReadObjectIdentifier()
      if ($oid -eq '2.5.4.10') {
        $tag = $attribute.PeekTag()
        if ($tag.TagClass -ne [System.Formats.Asn1.TagClass]::Universal -or
            $tag.TagValue -notin @(12, 19, 20, 28, 30)) {
          throw 'Invalid publisher organization encoding'
        }
        $organizations.Add($attribute.ReadCharacterString([System.Formats.Asn1.UniversalTagNumber]$tag.TagValue))
      } else {
        $null = $attribute.ReadEncodedValue()
      }
      $attribute.ThrowIfNotEmpty()
    }
  }
  $reader.ThrowIfNotEmpty()
  if ($organizations.Count -ne 1 -or
      -not [string]::Equals($organizations[0], 'Friendly Ventures LLC', [StringComparison]::Ordinal)) {
    throw 'Unexpected Authenticode publisher organization'
  }
}
