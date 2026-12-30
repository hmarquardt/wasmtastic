;; AgentForge Reconcile Core (WebAssembly Text Format)
;; Deterministic integer-cent invoice vs. purchase-order matching kernel.
;;
;; Memory layout (caller ensures memory is grown appropriately):
;;   PO table:      offset = po_ptr,  count = po_count  (stride 16 bytes each)
;;     +0:  i32 po_id
;;     +4:  i32 vendor_hash
;;     +8:  i32 amount_cents
;;     +12: i32 remaining_cents (initialized to amount_cents by kernel)
;;
;;   Invoice table: offset = inv_ptr, count = inv_count (stride 24 bytes each)
;;     +0:  i32 inv_id
;;     +4:  i32 vendor_hash
;;     +8:  i32 po_id (-1 if missing)
;;     +12: i32 amount_cents
;;     +16: i32 inv_key_hash (for duplicate invoice detection)
;;     +20: i32 status_out
;;            0 = MATCHED_EXACT
;;            1 = MATCHED_VARIANCE (within tolerance_cents)
;;            2 = SPLIT_PO_PARTIAL (multiple invoices consuming same PO)
;;            3 = DUPLICATE
;;            4 = UNMATCHED
;;            5 = VARIANCE_OVER_TOLERANCE
;;
;;   Summary output: offset = out_ptr (stride 4 bytes x 8 = 32 bytes)
;;     +0:  i32 total_invoice_cents
;;     +4:  i32 matched_po_cents
;;     +8:  i32 variance_cents
;;     +12: i32 cnt_matched
;;     +16: i32 cnt_variance
;;     +20: i32 cnt_split
;;     +24: i32 cnt_duplicate
;;     +28: i32 cnt_unmatched

(module
  (memory (export "memory") 4)

  ;; Deterministic integer-cent reconciliation pass.
  ;; Returns matched + variance + split + duplicate + unmatched (should equal inv_count).
  (func (export "reconcile")
    (param $po_ptr i32)
    (param $po_count i32)
    (param $inv_ptr i32)
    (param $inv_count i32)
    (param $tol_cents i32)
    (param $out_ptr i32)
    (result i32)

    (local $i i32)
    (local $j i32)
    (local $k i32)
    (local $po_addr i32)
    (local $inv_addr i32)
    (local $cmp_addr i32)
    (local $vendor i32)
    (local $po_id i32)
    (local $amt i32)
    (local $key_hash i32)
    (local $is_dup i32)
    (local $found_idx i32)
    (local $po_amt i32)
    (local $po_rem i32)
    (local $diff i32)
    (local $abs_diff i32)

    (local $tot_inv_cents i32)
    (local $tot_po_cents i32)
    (local $tot_var_cents i32)
    (local $cnt_exact i32)
    (local $cnt_var i32)
    (local $cnt_split i32)
    (local $cnt_dup i32)
    (local $cnt_unmatched i32)

    ;; 1. Initialize PO remaining_cents = amount_cents
    (local.set $j (i32.const 0))
    (block $init_done
      (loop $init_loop
        (br_if $init_done (i32.ge_u (local.get $j) (local.get $po_count)))
        (local.set $po_addr (i32.add (local.get $po_ptr) (i32.mul (local.get $j) (i32.const 16))))
        (i32.store offset=12 (local.get $po_addr) (i32.load offset=8 (local.get $po_addr)))
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br $init_loop)
      )
    )

    ;; 2. Process each invoice in deterministic order
    (local.set $i (i32.const 0))
    (block $inv_done
      (loop $inv_loop
        (br_if $inv_done (i32.ge_u (local.get $i) (local.get $inv_count)))
        (local.set $inv_addr (i32.add (local.get $inv_ptr) (i32.mul (local.get $i) (i32.const 24))))
        (local.set $vendor (i32.load offset=4 (local.get $inv_addr)))
        (local.set $po_id (i32.load offset=8 (local.get $inv_addr)))
        (local.set $amt (i32.load offset=12 (local.get $inv_addr)))
        (local.set $key_hash (i32.load offset=16 (local.get $inv_addr)))

        (local.set $tot_inv_cents (i32.add (local.get $tot_inv_cents) (local.get $amt)))

        ;; 2a. Check duplicates against earlier invoices (exact vendor + key_hash + amount)
        (local.set $is_dup (i32.const 0))
        (local.set $k (i32.const 0))
        (block $dup_done
          (loop $dup_loop
            (br_if $dup_done (i32.ge_u (local.get $k) (local.get $i)))
            (local.set $cmp_addr (i32.add (local.get $inv_ptr) (i32.mul (local.get $k) (i32.const 24))))
            (if
              (i32.and
                (i32.eq (i32.load offset=16 (local.get $cmp_addr)) (local.get $key_hash))
                (i32.and
                  (i32.eq (i32.load offset=4 (local.get $cmp_addr)) (local.get $vendor))
                  (i32.eq (i32.load offset=12 (local.get $cmp_addr)) (local.get $amt))
                )
              )
              (then
                (local.set $is_dup (i32.const 1))
                (br $dup_done)
              )
            )
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $dup_loop)
          )
        )

        (if (local.get $is_dup)
          (then
            (i32.store offset=20 (local.get $inv_addr) (i32.const 3))
            (local.set $cnt_dup (i32.add (local.get $cnt_dup) (i32.const 1)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $inv_loop)
          )
        )

        ;; 2b. Locate matching PO by po_id (if >= 0) and vendor_hash
        (local.set $found_idx (i32.const -1))
        (if (i32.ge_s (local.get $po_id) (i32.const 0))
          (then
            (local.set $j (i32.const 0))
            (block $po_done
              (loop $po_loop
                (br_if $po_done (i32.ge_u (local.get $j) (local.get $po_count)))
                (local.set $po_addr (i32.add (local.get $po_ptr) (i32.mul (local.get $j) (i32.const 16))))
                (if
                  (i32.and
                    (i32.eq (i32.load offset=0 (local.get $po_addr)) (local.get $po_id))
                    (i32.eq (i32.load offset=4 (local.get $po_addr)) (local.get $vendor))
                  )
                  (then
                    (local.set $found_idx (local.get $j))
                    (br $po_done)
                  )
                )
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (br $po_loop)
              )
            )
          )
        )

        (if (i32.lt_s (local.get $found_idx) (i32.const 0))
          (then
            (i32.store offset=20 (local.get $inv_addr) (i32.const 4))
            (local.set $cnt_unmatched (i32.add (local.get $cnt_unmatched) (i32.const 1)))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $inv_loop)
          )
        )

        ;; 2c. Compare invoice amount to PO remaining_cents & original amount
        (local.set $po_addr (i32.add (local.get $po_ptr) (i32.mul (local.get $found_idx) (i32.const 16))))
        (local.set $po_amt (i32.load offset=8 (local.get $po_addr)))
        (local.set $po_rem (i32.load offset=12 (local.get $po_addr)))
        (local.set $diff (i32.sub (local.get $amt) (local.get $po_rem)))
        (local.set $abs_diff
          (select (i32.sub (i32.const 0) (local.get $diff)) (local.get $diff) (i32.lt_s (local.get $diff) (i32.const 0)))
        )

        (if (i32.eq (local.get $diff) (i32.const 0))
          (then
            ;; Exact match (full PO if po_rem == po_amt, else closing split-PO invoice)
            (if (i32.eq (local.get $po_rem) (local.get $po_amt))
              (then
                (i32.store offset=20 (local.get $inv_addr) (i32.const 0))
                (local.set $cnt_exact (i32.add (local.get $cnt_exact) (i32.const 1)))
              )
              (else
                (i32.store offset=20 (local.get $inv_addr) (i32.const 2))
                (local.set $cnt_split (i32.add (local.get $cnt_split) (i32.const 1)))
              )
            )
            (local.set $tot_po_cents (i32.add (local.get $tot_po_cents) (local.get $amt)))
            (i32.store offset=12 (local.get $po_addr) (i32.const 0))
          )
          (else
            (if (i32.and (i32.gt_s (local.get $po_rem) (local.get $amt)) (i32.gt_s (local.get $amt) (i32.const 0)))
              (then
                ;; Partial / split PO shipment consuming part of remaining balance
                (i32.store offset=20 (local.get $inv_addr) (i32.const 2))
                (i32.store offset=12 (local.get $po_addr) (i32.sub (local.get $po_rem) (local.get $amt)))
                (local.set $tot_po_cents (i32.add (local.get $tot_po_cents) (local.get $amt)))
                (local.set $cnt_split (i32.add (local.get $cnt_split) (i32.const 1)))
              )
              (else
                ;; Variance (within or over tolerance)
                (if (i32.le_s (local.get $abs_diff) (local.get $tol_cents))
                  (then (i32.store offset=20 (local.get $inv_addr) (i32.const 1)))
                  (else (i32.store offset=20 (local.get $inv_addr) (i32.const 5)))
                )
                (local.set $tot_po_cents (i32.add (local.get $tot_po_cents) (local.get $po_rem)))
                (local.set $tot_var_cents (i32.add (local.get $tot_var_cents) (local.get $diff)))
                (i32.store offset=12 (local.get $po_addr) (i32.const 0))
                (local.set $cnt_var (i32.add (local.get $cnt_var) (i32.const 1)))
              )
            )
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $inv_loop)
      )
    )

    ;; 3. Store summary
    (i32.store offset=0 (local.get $out_ptr) (local.get $tot_inv_cents))
    (i32.store offset=4 (local.get $out_ptr) (local.get $tot_po_cents))
    (i32.store offset=8 (local.get $out_ptr) (local.get $tot_var_cents))
    (i32.store offset=12 (local.get $out_ptr) (local.get $cnt_exact))
    (i32.store offset=16 (local.get $out_ptr) (local.get $cnt_var))
    (i32.store offset=20 (local.get $out_ptr) (local.get $cnt_split))
    (i32.store offset=24 (local.get $out_ptr) (local.get $cnt_dup))
    (i32.store offset=28 (local.get $out_ptr) (local.get $cnt_unmatched))

    (i32.add
      (i32.add (local.get $cnt_exact) (local.get $cnt_var))
      (i32.add
        (local.get $cnt_split)
        (i32.add (local.get $cnt_dup) (local.get $cnt_unmatched))
      )
    )
  )
)
