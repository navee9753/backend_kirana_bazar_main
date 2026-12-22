package com.kirana.inventory.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

public record BarcodeRequest(
        @NotBlank(message = "Barcode is required")
        @Size(max = 64, message = "Barcode must be 64 characters or fewer")
        String barcode
) {
}